# provenance-mcp: shared provenance design

*Status, 2026-11-29: canonical design. The service in this repo implements it.*

This is the **normative** document for everything the apps share: the
provenance shape, collaboration rules, contributor matching, credit
templates, the match table, `resolve`, and the conformance fixtures. App
documents describe only their own parts and point here:

- Concept Clusters: `docs/PROVENANCE-STAMPS.md`, for stamping policy and write domains;
- iasp-build: `docs/proposals/AI Disclosure.md`, for `ai-disclosure`, snapshot
  vendoring, the Python port and the iasp-mcp transition.

Background and history: [handoff-from-terminology-mcp.md](handoff-from-terminology-mcp.md),
[migration-from-concept-clusters.md](migration-from-concept-clusters.md), and
iasp-build's original proposal, kept here as [AI Disclosure.md](AI%20Disclosure.md).
Where this document and those differ, this document wins.

## Principles

1. **One contributor record per work.** A work has one `provenance` object
   that names everyone who contributed, human or generative. Any new need
   becomes a field on a contributor entry, never a new key or sidecar.
2. **Two records, kept apart.** The document's `provenance` says *who*
   contributed. The **assistance stamp**, an audit record, says *what happened*
   at an invocation. The stamp never enters the document.
3. **Stamped at the boundary, not by the agent.** A write-domain server
   records provenance inside its own tool handlers. The agent never receives
   or submits `provenance` and never calls a provenance tool. provenance-mcp
   serves write servers and human reviewers, not authoring agents.
4. **Reuse identifiers, don't maintain them.**
   - Systems and providers come from terminology-mcp's `generative-systems` scheme.
   - Models come from [models.dev](https://models.dev) vendor ids.
   - Wikidata Q-ids are links, never keys.
5. **Fail open, warn loudly.** An unknown name is human and an unknown model
   is kept as written. Builds warn, and stamping never fails an authoring call.

## Who does what

| Component | Lives in | Role |
|---|---|---|
| `generative-systems` scheme | terminology-mcp | The single source for systems (depth 1) and providers (depth 0), edited in terminology-mcp's editor |
| models.dev | external | Model ids, display names, makers |
| Provenance service | provenance-mcp, on the LAN | `POST /api/stamp`: client identification, model resolution, contributor upsert, collaboration, credit line. Write servers call it from their own tool handlers. Its rules (`src/rules/`) pass the conformance fixtures. |
| Central editor | provenance-mcp | Model overlay, credit templates, sightings review |
| Provenance editor | provenance-mcp, served | `POST /api/edit`: what a person changes on a document's provenance (their part, the agents' models, reasoning and switch, naming an unnamed agent, a reviewer), applied the same way for every app |
| Match table | provenance-mcp, served | Versioned JSON: the models.dev snapshot, the originator census and crosswalk taken with that snapshot, credit templates, and fallback systems, plus live systems, the database's overlay and client rules, and infrastructure from `data/clients.json`. Apps query the service; they don't keep copies, except iasp-build's fallback |
| Storage | the cluster's Postgres (`provenance` database on postgresql.localdomain) | Sightings, stamps, probes, the model overlay, follower state |
| Conformance fixtures | provenance-mcp `conformance/` | Normative input → output cases that every implementation must pass |
| Sightings queue, check-ins | provenance-mcp service | Unknown client names from unidentified stamps, from `initialize` check-ins and from probes |
| Callers | iasp-mcp, iasp-build, CC | Call the service over the LAN: `/api/credit` (renderers and builds), `/api/stamp` and `/api/identify` (write servers), `/api/edit` (apps that let a person edit provenance), `/api/match-table` (pickers). No vendored tables or ported rules (John, 2026-11-28), except iasp-build's fallback (2026-12-29) |
| Stamp policy and audit | each write server | What earns credit and which write domains exist. The app's own audit table, if it keeps one, is its system of record |
| Nothing | read-only apps and servers behind the managed portal | They don't stamp, and they don't call the service |

## The `provenance` object

```yaml
provenance:
  collaboration: humanPrimary
  contributors:
    - "John Majerus"
    - { name: "Claude", model: "anthropic/claude-opus-5-5" }
    - "Codex (gpt-6-sol)"
    - { name: "Cursor", model: "xai/grok-4.7" }
    - { name: "NewTool", kind: generative }
    - { name: "Muse", model: "Muse Spark 2.0", unlisted: true }
  reviewedBy: "Jane Editor"
```

| Field | Meaning |
|---|---|
| `collaboration` | `human` \| `humanPrimary` \| `aiPrimary` \| `ai`. Optional; inferred when missing. |
| `contributors` | Ordered list. Each entry is a bare name or `{name, model?, reasoning?, kind?, unlisted?}`. Humans and systems mix freely. |
| `contributors[].model` | Preferably a qualified models.dev id (`anthropic/claude-opus-5-5`). A bare id, a models.dev display name or an overlay label is accepted and resolved, as described under "Matching". |
| `contributors[].reasoning` | Reasoning level, when observed or recorded |
| `contributors[].kind` | `human` \| `generative`. It overrides the derived kind. |
| `contributors[].unlisted` | `true` when the model is known to be missing from models.dev. It silences the warning. |
| `reviewedBy` | A human credit. It is not a contributor. |

Kind is **derived, not stored**:

- an explicit `kind` wins;
- otherwise, a name that matches a system is `generative`;
- otherwise the contributor is `human`.

The compact stored form omits anything derivable, such as kind and provider.
An app whose renderer must not look names up can ask the editor to store kind
explicitly (`storeKind` on `/api/edit` and `/api/stamp`); a row with no kind stays valid.

### Collaboration

**Validation** rejects:

- `human` with a generative contributor;
- `ai` with a human contributor;
- `humanPrimary` or `aiPrimary` without at least one contributor of each kind.

**Inference**, when `collaboration` is missing:

- humans only → `human`;
- generative only → `ai`;
- a mix → `mixedDefault`, a **parameter** of the implementation. It is
  `humanPrimary` in manuscripts (iasp-build, iasp-mcp) and `aiPrimary` in
  Concept Clusters, whose documents start as agent drafts. The fixtures test
  both values; they do not fork per app.

## Matching

Implementations match against the **match table**, never against the live
services.

### Contributor name → system

Match case-insensitively, after trimming:

1. The full name equals a system's `label` or one of its `altLabels`.
2. Otherwise the name has the form `<label or altLabel> (<model>)`. The
   system matches, and `<model>` is resolved as a model.

Rules:

- **Only depth-1 terms (systems) match.** Providers never match, so a contributor named "Anthropic" stays human. That includes a provider's alternative labels, e.g. xAI's "SpaceX Super Intelligence" (fixture set 2).
- **Retired systems still match.** The match set includes them, and `status` is reported.
- **Renames keep the old label as an alt label,** so stored credits keep matching.
- Slugs are unique only within a depth. `cursor` and `kilo-code` are both a provider and a system.
- A trailing `(…)` on a name that matches no system yields
  `unresolved` with a warning. The name looks generative but isn't known.

### Model → models.dev id

The model comes from `model` or from the `(…)` tail. It is resolved in this order:

1. An **exact qualified id**, `provider/id`. A reseller-qualified id is kept as
   written. An unknown qualified id does not fall through to later steps.
2. A **bare id**, resolved to the model's **maker**, never a reseller. models.dev
   lists the same id under many providers, and the maker is the one on the
   maker list. A bare id with no maker entry warns and asks for the qualified form.
   A model's `status` (`deprecated`, or null) is not consulted. A retired model
   resolves the same way, with its maker still attached.
3. A **models.dev display name** of a maker row, case-insensitive. It is tried
   as written, then with the system label prefixed, which restores CC's stored
   short form: "Claude (Opus 5.5)" becomes "Claude Opus 5.5".
4. An **overlay label**, from the central editor's model overlay, tried in the
   same two forms. This is how picker labels such as "GLM 5.3" or
   "Spark 1.3", stored by Concept Clusters, resolve to `provider/id` (decision (a),
   2026-11-27). The mapping runs both ways: the table also gives the picker
   label for an id.
5. Otherwise the model is **unresolved**. It is kept exactly as written and
   warns, unless the entry sets `unlisted: true`.

[conformance/README.md](../conformance/README.md) has the exact rules. The
fixtures are normative.

Records written by machines carry the normalized `provider/id`.

### Two provider namespaces

The table carries two lists. They are joined only by `crosswalk`, and only
for the models.dev snapshot the table was built from:

- `generative-systems` provider slugs (depth 0);
- the **originator census**: models.dev provider ids whose rows in that
  snapshot are that company's own models, retired ones included. It is
  recorded in [data/makers.json](../data/makers.json) with an `asOf` date,
  and `sources.makerCensus` repeats that date. It is not a registry of going
  concerns. A deprecated model keeps its maker. A provider is omitted only
  when the rows under its id are not that company's models, as with a
  reseller catalog: those qualified ids resolve with `maker: null`.
  A maker may also be a generative-systems provider that has no models.dev
  catalog of its own. Microsoft is that case in the 2026-12-29 snapshot.
  MAI is Microsoft AI. The rows are `github-copilot/mai-code-*`, and
  `canonical` is `microsoft/mai-*`. There is no first-party row, so those
  copies keep Microsoft as their maker. A reseller copy of a company that
  does have its own catalog stays `maker: null`, and the bare id still
  resolves to the first-party row.

The slugs differ (for example `z-ai` vs `zai`) and overlap only partly.
`crosswalk` maps a provider slug to a census id, and it lists the pairs whose
strings already match, so equality is not a silent rule. A provider with no
entry is unmapped: picker suggestions return null, and `modelMakerMismatch`
does not run. A models.dev provider is not an originator just because a slug
matches it. The builder refuses a snapshot whose date is not the census
`asOf`, so a new committed table cannot keep last time's companies without
someone reading the file. The daily sync ("Following models.dev") keeps the
committed census, and flags a new company for a person instead.

## `resolve`

`resolve(name, model?)` returns a result for every input. It never returns null.

```json
{
  "input": { "name": "Codex (gpt-6-sol)", "model": null },
  "kind": "generative",
  "system": {
    "slug": "codex", "label": "Codex", "status": "active",
    "provider": "openai", "providerLabel": "OpenAI",
    "match": "label"
  },
  "model": {
    "id": "openai/gpt-6-sol", "name": "GPT-6 Sol",
    "maker": "openai", "makerLabel": "OpenAI",
    "pickerLabel": null,
    "local": false,
    "written": "gpt-6-sol",
    "match": "modelId"
  },
  "warnings": []
}
```

- `system.match`: `label` \| `altLabel` \| `kindOverride` \| `unresolved`.
  With `unresolved` or `kindOverride` and no system, every other `system`
  field is null. An explicit `kind: "human"` always clears the system.
- `model.match`: `providerId` \| `modelId` \| `modelName` \| `overlayLabel` \|
  `unlisted` \| `unresolved` \| `none`. `none` means no model was given.
- `model.local` is `true` for a local overlay exception, which has `id: null`.
- `model.written` is the model string as written.
- `warnings` use stable codes:
  - `generativeTailUnknownName`
  - `bareIdNoMaker`
  - `bareIdAmbiguous`
  - `unknownModel`
  - `retiredSystem`
  - `providerNotContributor`
  - `modelMakerMismatch`: a `provider-bound` system credited with a model
    whose maker is not the one `crosswalk` gives for that system's provider.
    It warns, never rejects; proxies make it possible, just unusual
    (fixture set 3, 2026-11-28). No warning when the provider is unmapped
    or the model's maker is unknown.

  The validation codes, such as `humanWithGenerative` or
  `authorNotContributor`, are listed in
  [conformance/README.md](../conformance/README.md).

## Credit line for renderers

`POST /api/credit` renders a document's own `provenance` for renderers such
as iasp-mcp, which call it over the LAN at render time instead of keeping a
third copy of the rules (agreed with iasp-mcp, approved by John, 2026-11-28).

```
POST /api/credit
{ "provenance": {...}, "params": { "mixedDefault": "humanPrimary", "preferred": "directed",
                                   "maxLength": 160, "templates": {...}, "authors": ["..."] } }
→ { "creditLine": "...", "contributors": [{ index, valid, name, kind, system, model, bylineName, warnings }],
    "warnings": [{ "index": 2, "code": "modelMakerMismatch" }], "errors": ["..."], "matchTable": {...sources} }
```

- `errors` are the validation codes (conformance/README.md, "Collaboration").
  `authors` enables `authorNotContributor`.
- The line is rendered when the contributor entries are well-formed, even
  when other errors (e.g. a collaboration contradiction) are reported. With a
  malformed entry, `creditLine` is null.
- It writes nothing: no stamp, no sighting.
- When the service is unreachable, the renderer falls back to a hand-written
  `ai-disclosure.statement`, or prints nothing. It never invents a line.
- Rendered documents show this credit line, never a stamp.
- The structural schema for the block is
  [schema/provenance.schema.json](../schema/provenance.schema.json).
  `ai-disclosure` (statement, placement, technical-note) is defined by
  iasp-build.

## Editor

`POST /api/edit` applies what a person changes on a document's provenance and
returns the editor's view of the result. Apps call it to show the editor (no
`fields`), to preview an edit, and on Save; the preview and the saved result
come from the same call, so they can't differ. It stores nothing about the
document: the app stores the returned provenance under its own policy. The rules are
`src/rules/edit.ts`.

```
POST /api/edit
{ "provenance": {...},
  "fields": { "part": "humanPrimary",
              "rows": [{ "key": "claude", "system": "claude-code", "model": "Opus 5.5", "reasoning": "high", "switch": "" }],
              "identify": { "system": "cursor", "model": "Grok 4.6" },
              "add": { "system": "codex", "model": "", "reasoning": "", "switch": "" },
              "reviewedBy": "Sam Reviewer",
              "remove": ["pat other"] },
  "options": { "authorName": "Jane Editor", "modelForm": "label", "mixedDefault": "aiPrimary",
               "suffixes": true, "collapseFamilies": true, "preferred": "directed", "maxLength": 160 } }
→ 200 { "provenance": {...}, "changed": true, "view": {...} }
→ 422 { "error": { "code": "humanWithAgent", "message": "..." }, "view": {...the unchanged provenance's view} }
```

**Your part** is one of `human` (Wrote it), `humanPrimary` (Directed it),
`aiPrimary` (Edited it), `reviewed` (Reviewed it: mode `ai`, you as the
reviewer) or `ai` (None). Every part but `ai` names you, so it needs
`options.authorName`, which the app resolves from its own sign-in and never
takes from the form. A part that names a person adds you as a human
contributor, and one that doesn't (`reviewed`, `ai`) takes you off, so a
mistaken self-credit is undone by choosing None. The mode is set as asked or
refused; it is never changed to one that fits. A saved mode that names a person is your part only when that person
is you; otherwise the view's `part` is empty, and an edit that leaves it empty
keeps the saved credit.

**Rows** are the agent contributors, addressed by `key` (the stored name,
normalised) and edited together, so a change to one never moves another's
key. A field left out keeps its value and `""` clears it. `system` may move a
row to another member of its family, and nothing else. Rows that end with the
same name merge into the first. A row named in `rows` is stored as the credit
line prints it, even when its model only matched the stored text: under
`modelForm: "label"`, "Claude Code (Claude Opus 5.5)" becomes "Claude Code
(Opus 5.5)" and "Codex (gpt-6-luna)" becomes "Codex (GPT-6 Luna)". A row not
named is left exactly as stored.

**Remove** takes contributors off by row key, agents and people alike, before
any other edit, so a removed row's edits go with it; a key no contributor has
is ignored. The mode then follows the contributors left, as it does when they
change any other way. Removing every contributor is refused (`noContributors`).

**Identify** names the unnamed placeholder (`generative assistance`) in place:
one agent ran, and now it has a name. While the placeholder is the only agent,
`add` names it instead. Naming it as a client already credited, or as a name a
person already has, is refused.

**Options:** `modelForm` is stamp's (`id`, or `label` for "Claude (Opus 5.5)");
`mixedDefault` is used when contributors change; `normalize: true` rewrites
every recognised agent row into that stored form, with no other edit needed
(`changed` says whether any name moved), for a one-off pass over documents
saved before; `storeKind: true` writes every row it stores as an object with
an explicit `kind`, never a bare name, and with `normalize` gives every row
one: a name no system matches is stored as `human`, as the credit line reads
it, and listed in the response's `unmatched` (your own name excepted) for
someone to check; the credit params, including
`suffixes` and `collapseFamilies`, shape the view's `creditLine` and `summary`.

**The view** carries everything an editor shows: `creditLine`; `summary` (the
mode, each contributor and its kind, the reviewer); `you`; `part`; `parts`,
each labelled by the byline it gives in the table's templates ("Directed it: By
…, with editorial direction by you"); `reviewedBy` (someone other than you,
empty when you are the reviewer); `rows`, each with its system, model, picker
offers (`models`), reasoning, switch and `family`; `people`, the people
credited other than you (and you, while your part isn't one that credits you
as a contributor: a saved None or Reviewed it that still lists you), each with
`key`, `name` and `you`; `systems` to add, with their
offers and family root (`family`); and the reasoning and switch choices.

**Refusals** (`error.code`): `noAuthorName`, `partInvalid`, `humanWithAgent`,
`aiWithHuman`, `modeNeedsAgent`, `noContributors`, `unknownSystem`, `noPlaceholder`,
`duplicateSystem`, `nameCollision`, `notInFamily`, `reasoningInvalid`,
`switchInvalid`, `reviewedByTooLong`. Adding an agent under a name a person
already has is `nameCollision`, and an author whose name is also a system's is
stored as `{name, kind: human}`. A malformed request is a 400, not a refusal:
a contributor that is not a name or an object with one, or a field value that
is not a string.

### Editor element

`GET /elements/provenance-editor.js` serves `<provenance-editor>`, the editor
any app can show (`src/elements/provenance-editor.js`, served as it is). It
draws the view and posts what the person changed as one form field: the JSON
`fields` that `/api/edit` takes. Each agent row and each person in `people`
has a remove button, which marks the row (and undoes that); a marked row's
key is posted in `remove`.

```html
<provenance-editor name="provenanceEdit" endpoint="/admin/provenance/edit"
                   provenance='{"collaboration":"ai","contributors":["Claude"]}'
                   no-name-message="Set AUTHORING_AUTHOR_NAME."></provenance-editor>
```

An app adds three things, and keeps the browser talking only to itself:

1. **The script,** proxied from the service (or copied at deploy), loaded as a
   module.
2. **An endpoint** that takes `{provenance, fields}`, adds the app's options
   (`authorName` from its sign-in above all), forwards them to `/api/edit` and
   returns the answer as it is. The element calls it with no fields for the
   first view, unless a `view` attribute already carries one, and then on each
   change for the live preview. The preview updates only the read-only lines;
   the controls stay as drawn.
3. **On Save,** the posted field's `fields` go to `/api/edit` with the
   provenance the app has *stored*, never the one the browser carried. The
   app stores the returned provenance, or shows the refusal.

The element is form-associated: it posts under its `name` in its form, or in
the form its `form` attribute names, and only once the person has changed
something. An untouched editor posts nothing, so saving the rest of a form
never needs the service. While the preview finds an edit refused, the element
is invalid, so the form can't be sent with it.

**When the service doesn't answer, nothing is blocked.** With no first view the
element shows `unavailable-message` and its `unavailable` slot (the app's
read-only byline, say) and posts nothing. A preview that gets no answer, or any error
status but 422 (a proxy's 502 or 503, whatever its body), says so and leaves
the form valid; the change still posts, and the app saves the
rest of the form even if the service is still down at Save, keeping the stored
provenance and saying the provenance change wasn't saved. Its shadow DOM keeps
a host page's form styles out. Slots: `intro` above the rows, `notes` below
them, `unavailable` in place of the editor when the service is down (`intro`
and `notes` still show). `no-name-message` explains, in the app's words, why no one can be
credited as you; `storage-key` names its "use last" memory.

"Use last": on submit the element remembers, per drafting client (its family
root), the model, reasoning, switch and family member set on each row, in
this browser. A row whose fields are blank, and agree with that memory, gets a
button that fills them. Nothing is filled until it's clicked.

### Selections

The service counts the models people choose in the editor, for the admin page's
**Selections** tab and `GET /api/selections`. Every app's editor goes through
`/api/edit`, so apps do nothing for this.

- **What counts:** a model that the edited credit has and the credit before it
  didn't. Moving a row within its family with the same model, or saving
  unchanged, doesn't count. Nor does a refused edit.
- **Once a day:** previews and the save repeat the same edit, so the same
  choice on the same credit counts once a day (UTC). Two documents with the
  same credit, changed the same way on one day, count as one. The service
  remembers this in memory, so a restart can count a choice again.
- **What it isn't:** usage. A choice that is never saved counts, and models
  that agents report through `/api/stamp` don't. What becomes of a document is
  its app's business, so nothing here follows saves or deletes.
- **What is stored:** a total per day, system and model. Never the user, the
  document or the app. A count that can't be stored is logged and the edit goes
  through.

### Families

A client rule that credits a client as another system (`creditAs`, the
Claude-family rule) puts the two in one family, rooted at the system credited:
today Claude and Claude Code. The scheme keeps both systems. A family lets an
editor move a row between its members, lets a model be written after any of
its labels ("Claude Code (Opus 5.5)" resolves as "Claude Opus 5.5"), and lets a
byline show its rows as one entry (`collapseFamilies`).

## Credit templates

Credit templates are **canonical and normative**. The central editor owns
them, and they ship in the match table.

| Id | Template |
|---|---|
| `directed` | `By {hosts}, with editorial direction by {author}` |
| `compact` | `{hosts}; editor: {author}` |
| `draftedOnly` | `Drafted with {hosts}` |
| `humanOnly` | `By {author}` |
| `aiPrimary` | `Drafted with {hosts}; edited by {author}` (hard-coded in CC today, promoted to a template here) |

- `preferred` sets the template for a mixed byline. Today it is `directed`.
  `maxLength` is 160.
- When a credit line is too long, the `; reviewed by {reviewer}` suffix is
  dropped first. If the line is still too long, there is no line.
- The canonical rendering rules, including how lists are joined, are the
  `renderProvenanceL1` fixtures.
- **Local override only when absolutely necessary.** An app may override a
  template only by declaring it by name in its own config. The override is
  logged at build or stamp time and is never silent.
- **Parse rules are not shared.** Templates write new bylines. Parse rules
  read bylines already stored, so they belong to each app that has stored
  bylines, and they are frozen. When a canonical template's wording changes,
  such an app adds a parse rule for the old wording and never edits an
  existing one. Concept Clusters keeps its ordered accept list locally,
  including the parse-only `legacyAssist` and `assistedBy` rules.
- **Per app:** `defaultAuthorName`, `exampleHost`, `exampleAuthor`.

## Stamping service

This applies only where an MCP frame exists, on write servers that agents
connect to **directly**, as with Concept Clusters. Manuscript builds have no
frame, and match only the names that authors write. Read-only applications
don't stamp at all.

A write server makes one LAN call to provenance-mcp from inside its own tool
handler. The rules live once, in the service, not copied into each
application. The agent never calls a tool (principle 3).

```
POST /api/stamp
{
  "app": "concept-clusters",            // required
  "tool": "save_puzzle_draft",          // optional, for the audit log
  "creditWorthy": true,                 // required: the app's own policy decides
  "mixedDefault": "aiPrimary",          // optional, default humanPrimary
  "modelForm": "label",                 // optional: "id" (default) or "label"
  "storeKind": true,                    // optional: every row written is an object with kind
  "provenance": { ...document's current provenance... },
  "frame": {                            // only what describes the client
    "clientInfo": { "name": "...", "title": "...", "version": "...", "model": "..." },
    "userAgent": "Claude-User",
    "metaKeys": ["com.anthropic/session"],
    "meta": { "x-codex-turn-metadata": { "model": "...", "reasoning_effort": "..." } },
    "oauth": { "clientId": "...", "redirectUri": "https://claude.ai/api/mcp/auth_callback" }
  }
}
→ 200 { "client": {...identity...}, "provenance": {...}, "changed": true,
        "creditLine": "...", "warnings": [] }
```

- **The frame is filtered on arrival.** Fields other than those shown are
  dropped, `_meta` values other than Codex's model hints are ignored, and
  nothing about the user is accepted or stored.
- **`clientInfo`** is what the app knows from its own session: the
  per-request envelope key `io.modelcontextprotocol/clientInfo`, or
  `initialize`'s clientInfo.
- **`oauth`** comes from the Cloudflare Access token's `oauth` claim. Access
  signs it, so the app passes what it already verified.
- **Client identification** uses the match table's `clients` rules, in
  priority order; the first match wins. The service's database holds them,
  seeded once from `data/clients.json`, and the admin page edits them. Each
  rule can match on:
  - the Access-attested redirect URI host, e.g. `claude.ai` → Claude;
  - `clientInfo` name, name pattern or title;
  - `_meta` keys, e.g. Copilot's `vscode.*`;
  - the user agent, e.g. `Claude-User` → Claude.

  The rules are Concept Clusters' fingerprints, ported, plus measured
  redirect URIs.

  Order: rules that match on anything but the user agent, then reviewed
  names (`altLabel` sightings), then a client name that is exactly a
  system's slug or label (via `systemName`), then user-agent-only rules.
  Slugs are client ids, so a client that names itself by its slug, such as
  OpenCode's `opencode`, needs no rule. Alternative labels don't count: they
  are written names, not client ids.
- **Model and reasoning hints are observations, not attestations.** An
  observed model (Codex turn metadata, Muse's client name) beats a
  self-declared `clientInfo.model`.
- **Retired models:** a live report produces a `retiredModel` warning and
  preserves the report in the audit log. A new stamp may still credit the
  identified system. It leaves the retired model and its reasoning out of the
  new credit and preserves any existing model credit.
- Authoring apps that accept manually entered credits can pass
  `params.newContributorIndexes` to `POST /api/credit`. A retired model in
  one of those rows produces a `retiredModel` validation error. Historical
  rows remain valid for rendering.
- **Historical corrections** use `POST /api/credit/correct` with the
  existing provenance, corrected system and model, contribution date and
  reason. Supply a zero-based `contributorIndex` to replace a row. The date
  must predate retirement and fall on or after the recorded release date when
  available. When the effective retirement date is unknown, the correction
  must predate its recording and returns `retirementDateUnknown`. The
  service records the reason and date in the audit log. The app saves the
  returned provenance.
- **Stored form (`modelForm`):**
  - `id`, the default, stores `{name: "Codex", model: "openai/gpt-6-sol"}`,
    using the observed string when the model doesn't resolve;
  - `label` folds the model into the name as its display label, e.g.
    `"Codex (GPT-6 Sol)"`. That is the form Concept Clusters stores, so it can
    render bylines in-process and in its public build without the match table.

  Matching reads both forms, so an app picks one and keeps it.
- **Explicit kind (`storeKind`):** every row the stamp writes is stored as an
  object with `kind: "generative"`, never a bare name, as the editor's
  `storeKind` does; rows it leaves alone stay as stored.
- **Upsert,** only when `creditWorthy`:
  - the identified system is added, or updated in place: a stamp without a
    model keeps the stored model;
  - then collaboration is reconciled with `mixedDefault`, as in CC's
    `reconcileCollaboration`.
- **Claude-family rule:** claude.ai web reports itself as `claude-code`, so a
  `claude-code` frame credits **Claude**, and only an editor upgrades it to
  Claude Code. Claude rows belong to the editor: once one exists, a stamp only
  adds a row for a model no Claude row has yet. A claude.ai redirect URI
  identifies Claude directly. A *written* "Claude Code" always matches
  `claude-code`.
- **Unidentified client:** a credit-worthy write adds the unnamed
  contributor `generative assistance` (with `kind: generative`), but only when
  no generative contributor is on record. The client name is queued as a
  sighting.
- **Identify only:** `POST /api/identify {frame}` returns `{client}` for calls
  that write nothing, such as CC's agent reviews. `client.label` is the
  credited system's display label ("Claude" for `claude`), null when
  unidentified. It writes no stamp row,
  though an unidentified client name still becomes a sighting. With
  `observe: false` (a caller replaying a stamp it stored as unidentified) it
  records no sighting, and an unidentified answer adds `sighting: {status}`
  when the name has one. CC stops replaying a name whose status is `ignored`
  or `infrastructure`.
- **`changed: false`** means the returned provenance is exactly the one
  sent, or `{}` when none was sent, so an app can skip storing it.
- **The service is pure for the document.** The app stores the returned
  provenance in its own document. The service keeps an audit row per call
  (`GET /api/stamps`): app, tool, client identity, outcome. Never the
  document or the user.
- **Failure:** if the service is slow or unreachable, the app leaves
  provenance unchanged and records the filtered frame as a **deferred** stamp
  in its own audit. When the service is back, it replays deferred stamps for
  that document; the next credit-worthy stamp also catches up. A stamp never
  fails an authoring call.

  The app must **not** add `generative assistance` as a fallback. "Unnamed"
  means the client was never recognisable, not that the service was down.
  The service never replaces an unnamed row when a named system arrives
  later, because the unnamed row may be a different collaborator. (Raised by
  the CC session, 2026-11-28.)

## Sightings and check-ins

- **Sources:**
  - **initialize check-ins.** Every 2025-era client that connects to
    provenance-mcp sends `clientInfo` in `initialize`, and the HTTP layer
    records it silently, with no tool call.
  - **request check-ins.** A 2026-07-28 client sends no `initialize`; it
    carries `clientInfo` in every request's `_meta` envelope, recorded the
    same way (source `request`). The v2 server SDK (2026-11-30) serves both
    eras from one handler.
  - **probes.** `probe_mcp_client` reads the per-request clientInfo
    (`_meta["io.modelcontextprotocol/clientInfo"]`, 2026-07-28 protocol).
  - **relayed probes** from servers whose clients this service can't see,
    such as concept-clusters' stdio probe (`POST /api/probes`, marked with
    `transport` and `via`).
  - **forwarded records** for unidentified clients, from write servers'
    stamp paths (`POST /api/sightings`).

  The Authoring MCP Portal is a managed Cloudflare MCP Portal, so it can't run
  our code and can't check names in itself. **Measured 2026-11-28:** the portal
  hides the end client completely. Upstream servers see:
  - an `initialize` from `mcp-client` 1.1.0;
  - user agent `Cloudflare-MCP-Portal`;
  - protocol 2025-11-25;
  - no per-request clientInfo and no `_meta` keys.

  A probe from Claude on the web through the portal recorded only that. So
  neither check-ins nor stamps behind the portal can name the client. See
  "Attribution behind the managed portal".

**Measured 2026-11-28, Claude web connected directly**
(`https://provenance-mcp.majerus.us/mcp`, through Access, no portal):

- **initialize:** `claude-code`, titled "Claude Code", version
  `2.1.332-ccs.…`, from the chat session. Also `Anthropic/ClaudeAI` 1.0.0 and
  `Anthropic/Toolbox` 1.0.0 from connector setup. All three use user agent
  `Claude-User`.
- **Each call:** user agent `Claude-User`, `_meta` keys `com.anthropic/session`
  and `claudecode/toolUseId`, no per-request clientInfo.
- **Access token:** an app token whose `oauth` claim holds `client_id`, an
  opaque id assigned per dynamic registration, and `client_redirect_uri`, here
  `https://claude.ai/api/mcp/auth_callback`. Access signs it, so the redirect
  URI's host is an infrastructure-attested product identifier. It is stable
  across re-registrations, unlike `client_id`.

So direct connections identify Claude web fully, and only the portal hides it.

**Measured 2026-11-28, portal in on-behalf mode:** the token names the user,
but its `oauth` claim describes the portal's own registration with the
upstream server. The redirect URI is
`https://dash.cloudflare.com/<account>/…/mcp-server/oauth-callback/provenance`,
which is per server definition, not per portal. The user agent is still
`Cloudflare-MCP-Portal`, and `_meta` is dropped.

On-behalf mode carries the user, never the client. Two portals sharing a
server definition would share its registration too. Access request logs
record logins (time, IP, app), not calls, and the Gateway/MCP analytics
datasets have no user agent or client fields. So the managed portal cannot
carry client identity by any means we control.

## Attribution behind the managed portal

A write server that agents reach **through** the Authoring MCP Portal can't
identify the client from the frame. Attribution there falls back to the
existing rule for unidentified clients:

- a credit-worthy write adds the unnamed `generative assistance` contributor;
- a human editor names the system later.

Servers that agents connect to **directly**, as with Concept Clusters, keep
full frame-based identification.

The portal's own identity (`mcp-client` with user agent
`Cloudflare-MCP-Portal`) is recognised as the portal, never as a client
sighting.
- **Stored data for a sighting or probe:** only what a client says about itself: name, title, version,
  user agent, and the keys (never the values) of request metadata. Never a
  user, Access subject, session id, IP address, or request content. Identifying
  a client doesn't need them. The rule is only for these logs of agent
  connections; contributors and reviewers are named on purpose.
- **Queue entry:** normalised name, raw names, titles, versions and user agents
  seen, sources, first and last seen, count. Repeat sightings merge by
  normalised name. Intake is rate-limited per name, and on new names overall.
- **Automatic status:** `known` when the table's client rules recognise the
  name or it is a system's slug or label, `infrastructure` for gateways (`infrastructure` in the match table,
  e.g. the Cloudflare MCP portal), otherwise `unreviewed`. A reviewer's
  decision is never overwritten by classification.
- **Effects of a decision (2026-11-28):**
  - `altLabel` takes effect in the service at once: the sighting's raw names
    identify the chosen system in stamps. They rank after the table's rules,
    and before user-agent-only fallbacks.
  - Raw protocol client ids are identification data, not vocabulary
    alternative labels. Authors don't write them, and as alternative labels
    they would start matching written credits.
  - Human-facing names can be proposed as alternative labels once
    terminology-mcp ships `propose_change` (its PLAN.md step 6, not near-term).
    Until then, John adds them in terminology-mcp's editor.
  - **So any raw-id → system mapping an app needs comes from provenance-mcp**:
    the match table's `clients` rules, reviewed names, or `/api/stamp`. It
    never comes from vocabulary alternative labels. Concept Clusters
    recognises clients by slug today (slug = CC client id); other raw ids
    follow this rule. Agreed with terminology-mcp, 2026-11-28.

  - `newSystem` can be proposed with `POST /api/sightings/{key}/propose`. It
    is never automatic: a reviewer marks the sighting, then proposes it.
    - The proposal creates a provisional term under the provider, by stable
      id, with the sighting as evidence. Evidence is kept under
      terminology-mcp's 4 KiB limit: distinct names and titles, the latest
      versions and user agents with totals, dates, the count, the review note,
      and a pointer to the full sighting.
    - provenance-mcp then pulls the new system into its table straight away
      and marks the sighting `altLabel` for it, so the raw client name
      identifies it at once.
    - John confirms, edits or merges the provisional term in the editor. A
      wrong one is merged, not retired, because retired terms still match.
    - This needs `generative-systems` to have `proposalSource: optional`
      (approved by John, 2026-11-28). John can still add systems by hand.
- **Review,** in the central editor, or today with
  `POST /api/sightings/{key}/review`. Each sighting gets one of three outcomes:
  - **new system:** John adds it to `generative-systems` by hand;
  - **same as an existing system** (`altLabel`): the raw name identifies
    that system in provenance-mcp, e.g. `cursor-vscode` → Cursor. It is not
    added to the vocabulary;
  - **ignore,** e.g. MCP Inspector or test scripts.

  Review never creates terms in the vocabulary. Retired terms still match, so
  retiring junk would not stop it matching.

## Central editor

It edits:

- **The model overlay,** curated on top of models.dev. Each entry is a picker
  label that references a models.dev `provider/id`, or is explicitly flagged
  as a local exception for a model models.dev lacks, such as "Composer 2.5".
  Exceptions are reviewed for retirement once models.dev lists the model.
  Entries can be scoped to the systems whose pickers offer them, edited per
  entry or per system (see "Picker offers").
- **Credit templates,** as above.
- **Sightings review,** as above.

It does not edit systems or providers; terminology-mcp's editor does.

**Built 2026-11-28** as `/admin` on the service:

- The model overlay is stored in the service's database. It is seeded from
  `data/overlay.json` on first start, and the admin page owns it after that.
  A later seed file does not replace saved rows. One catalog backfill may add
  labels that are not stored yet, and may fill systems only where a saved
  entry still has none (John, 2026-11-28).
- Edits take effect at once: the served table merges the stored overlay, and
  `sources.overlay` = `{revision, source: "service"}`.
- *Export* writes `overlay.json` for committing back to the repo.
- Apps don't copy the table. They query the service live on the LAN. Only
  iasp-build has a saved copy, as a fallback ("Conformance fixtures").
- Credit templates are shown read-only. They change in `data/credit.json`
  and a deploy, because their wording affects every app and CC's frozen parse
  rules.
- Client identification rules are stored the same way: seeded once from
  `data/clients.json`, edited and reordered on the page, served with
  `sources.clients` = `{revision, source: "service"}`, exported as
  `clients.json`. Infrastructure rules stay in the file (John, 2026-11-28).
- **Probes to rules.** The server is stateless, so a probe's tool call and
  the client's `initialize` arrive in separate requests. The probe carries
  meta keys, user agent and Access OAuth fields; the client's name usually
  only comes in `initialize`. Each check-in is kept as an event (name, title,
  version, user agent, time; the latest 2,000), and the page pairs a probe
  with check-ins from its exact user agent in the hour before it, nearest
  first. It drafts a rule from both: the
  check-in name, vendor meta keys (not `io.modelcontextprotocol/*`), and the
  redirect host unless it's a loopback address. A probe through
  infrastructure gets no draft, and a draft with no likely system leaves it
  for the reviewer to pick. Nothing is saved until the reviewer saves it.
- Name patterns run on names any client chooses, so a pattern with a
  repeated group that contains a repeat or an alternation, or with a
  backreference, is refused (catastrophic backtracking).
- The page also reviews sightings, and shows stamps and the follow status.
It replaces Concept Clusters' `/admin/model-suggestions` page, its D1 model
list, and the `modelSuggestions` freeze kind.

## Match table

The match table is a single JSON document, served by provenance-mcp at
`GET /api/match-table`. Apps on the cluster query the service rather than
keep copies (John, 2026-11-28). The exception is iasp-build: its builds ask the
service for the credit line first, but it also ships a saved table as a fallback
(John, 2026-12-29; see "Conformance fixtures"). The service keeps a local cache
file of the served table. The endpoint defaults to schema 1, which carries the
full credit alias catalog in `overlay`. Schema 2 is available through
`GET /api/match-table?schema=2` and is the format published by the builder.

```json
{
  "schema": 2,
  "generated": "2026-11-27T00:00:00Z",
  "sources": {
    "generativeSystems": { "version": 695, "log": "b8e1db33-…" },
    "modelsDev": { "snapshot": "2026-11-27" },
    "makerCensus": { "asOf": "2026-11-27" },
    "overlay": { "revision": 1 }
  },
  "providers": [
    { "slug": "anthropic", "label": "Anthropic", "status": "active" }
  ],
  "systems": [
    {
      "slug": "claude-code", "label": "Claude Code", "altLabels": [],
      "status": "active", "provider": "anthropic",
      "links": [{ "uri": "http://www.wikidata.org/entity/Q138457287", "match": "exactMatch" }]
    }
  ],
  "makers": [
    { "id": "anthropic", "label": "Anthropic" }
  ],
  "crosswalk": [
    { "provider": "anthropic", "maker": "anthropic" },
    { "provider": "z-ai", "maker": "zai" }
  ],
  "models": [
    {
      "id": "anthropic/claude-opus-5-5", "provider": "anthropic",
      "name": "Claude Opus 5.5", "family": "claude-opus",
      "released": "2026-…", "status": null
    }
  ],
  "overlay": [
    { "label": "Composer 2.5", "model": null, "local": true, "systems": ["cursor"] }
  ],
  "modelAliases": [
    { "label": "Claude Opus 5.5", "model": "anthropic/claude-opus-5-5" },
    { "label": "Composer 2.5", "model": null, "local": true }
  ],
  "credit": {
    "templates": { "directed": "…", "compact": "…", "draftedOnly": "…", "humanOnly": "…", "aiPrimary": "…" },
    "preferred": "directed",
    "maxLength": 160
  }
}
```

- **`systems`** holds depth-1 terms, retired ones included. **`providers`**
  holds depth-0 terms. `links` may carry the SKOS match kinds plus `homepage`
  and `seeAlso`.
- **`models`** is trimmed from models.dev. Makers keep their full rows,
  including deprecated ones, and other providers keep `id`, `provider` and
  `name`, which is enough to validate a qualified id and to detect a bare id
  that exists only under resellers. `status` records models.dev's deprecation.
  It does not remove the maker, and resolution does not read it.
- **Versions:** consumers log `sources`, so every build or stamp records which
  vocabulary it matched against. `schema` changes only on a breaking change.
- **`providers[].altLabels`** and **`systems[].sets`** (additive in schema 1,
  2026-11-28). `sets` lists the explicit `generative-systems` collections a
  product belongs to: `chat-assistants`, `agent-harnesses`, or both, as for
  Cursor and Copilot. It describes the product, not a session. claude.ai web
  reports itself as `claude-code`, so a session's kind isn't always knowable.
  It is informational and isn't used in matching.
- **`clients`** (additive in schema 1) holds the client identification
  rules from the service's database (seeded from `data/clients.json`), used
  by the stamping service. iasp-build
  ignores it.
- **`overlay`** contains picker offers in schema 2. Every served entry names
  at least one system in `systems`. Picker consumers request `?schema=2`.
- **`modelAliases`** is the full ordered credit-matching catalog in schema 2.
  Schema 1 carries the same aliases in `overlay`. `?view=credit` also selects
  schema 1.

### Picker offers

A picker records the models that the system itself offers to users. A model's
maker and its presence in models.dev are evidence for suggestions, and a
reviewer saves the actual offer list. Third-party models can be explicitly
recorded when the system offers them. An app can provide its own override.

- Without a curated list, a system offers only models whose stored assignments
  name it. If no offers are recorded, the admin page shows **Availability unknown**.
- A curated system offers exactly its saved list. A saved empty list is distinct
  from unknown availability. Assigning an entry to a curated system in the
  model editor adds it to that list.
- An unassigned entry remains available for matching credits. Removing its last
  offer removes it from the picker view.
- Removing a model from one system records the system, model, time recorded,
  and optional effective date. Retiring a model is a catalog-wide action. It
  removes all aliases of that model from picker offers and keeps their
  retirement metadata in `modelAliases`. Canonical models retain their ID
  and model metadata in the match table even if a new upstream snapshot
  drops them. The maker stays on a retired model. Local aliases can share a
  `localModel` identifier to retire together. Undo checks the version of the
  retirement being reversed, keeps its historical snapshot, and restores
  assignments still present in the picker configuration. Saving a curated
  list preserves hidden retired assignments. Switching to model assignments
  follows the stored scopes.
- **Suggestions** for curating: entries whose model the crosswalk's maker
  makes, and local exceptions whose label starts with the system's or that
  maker's name. Null when the system's provider has no crosswalk entry.
- Every overlay write takes the overlay revision row first, so edits do not
  interleave. `overlay.json` stores assignments in each entry's `systems` and
  curated lists in `curated: {system: [labels]}`. Exports also carry
  `retirements` for restoring the catalog from seed.

### Where the table is published

- **The committed table** at
  [tables/match-table.json](../tables/match-table.json) holds the models.dev
  snapshot, credit templates, and the fallback systems and providers used
  when no generative-systems snapshot has been stored. The originator census
  and the crosswalk are the judgments made for that models.dev snapshot, and
  they are replaced with it.
  [scripts/build_match_table.py](../scripts/build_match_table.py) regenerates
  it from terminology-mcp's `/api/state`, a models.dev `api.json` download,
  [data/makers.json](../data/makers.json), [data/overlay.json](../data/overlay.json),
  [data/credit.json](../data/credit.json) and [data/clients.json](../data/clients.json).
  The census `asOf` must equal the snapshot date.
- **Consumers** don't vendor the table, except iasp-build for its fallback.
  They query the service, which serves the committed table merged with live
  systems and the database's overlay.
- **Picker consumers** read `GET /api/match-table?schema=2` for system offers.
- **Concept Clusters' pickers** read `GET /api/match-table` at run time.
- **The overlay** was seeded from CC's picker list in revision 1: 36 mapped
  labels and 8 flagged local exceptions. Revision 2 added "Muse Spark 2.0",
  the full form of "Spark 2.0". Three exceptions have a candidate models.dev
  id noted, awaiting review. Where models.dev lists
  both a moving alias and a dated snapshot, the overlay maps to the dated
  snapshot.

## Conformance fixtures

The fixtures live in `conformance/`. **They are normative**: if the prose here
disagrees with a fixture, the fixture wins, and the prose gets fixed.

- `conformance/table.json`: a frozen match table used only by the fixtures,
  so cases don't move when the live vocabulary does.
- One file per area, each holding
  `{ "area": "…", "cases": [{ "id", "input", "params"?, "expect" }] }`:

| File | Covers | Ported elsewhere |
|---|---|---|
| `match-system.json` | label, alt label, case, the `(model…)` tail, retired terms, providers never matching, unknown name with tail | yes |
| `resolve-model.json` | qualified id, bare id → maker not reseller, bare id with no maker, display name, overlay label both ways, unknown, `unlisted` | yes |
| `kind.json` | derived kind, explicit `kind` override | yes |
| `collaboration.json` | `inferCollaboration` with both `mixedDefault` values; `validateAuthoringProvenance` contradictions | yes |
| `credit-line.json` | `renderProvenanceL1` for every mode, list joining, `reviewedBy`, `maxLength` truncation, unnamed contributor suppression | yes |
| `stamp.json` | client identity from frames, Claude-family rule, unidentified contributor, `creditWorthy` gating | no (JS only) |

The service's TypeScript rules run every file in `npm test`. The fixtures
are the specification of the rules. iasp-build's builds call `/api/credit`
first. It also keeps a Python port of the rules and a saved match table, because
it is published on PyPI for people who don't run this service (John,
2026-12-29). A build uses them when the service gives no usable answer, when
`PROVENANCE_BASE=off`, or when a project pins its own table. iasp-build runs its
own copy of these fixtures against the port.

Fixture set 1 (2026-11-27) has every file except `stamp.json`. That file, and
the Claude-family collapse and reasoning suffixes in credit lines, wait on
open question 1.

## Following `generative-systems`

provenance-mcp subscribes to terminology-mcp as `provenance-mcp`
(`src/follow.ts`, every 5 minutes, and `POST /api/follow/tick` on demand):

- **Bootstrap** from `/api/state?scheme=generative-systems`, and take a new
  snapshot when the `log` id changes. Progress is then reported with
  `reset: true`.
- **Each tick** fetches `/api/changes?since=N&scheme=generative-systems`.
  The scheme is small, so any change triggers a fresh snapshot rather than
  applying changes one by one. The follower requests the snapshot at the
  checked version and verifies the log and version in the reply. If they
  differ, the next tick checks changes again from the previous cursor.
- **Runtime table:** the service serves the committed snapshot (models, the
  originator census and crosswalk for that snapshot, credit templates,
  fallback systems) with systems and providers
  from the live snapshot, overlay and client rules from the database, and
  infrastructure from `data/clients.json`. The result is written to the state directory
  (`match-table.runtime.json`) and re-derived on start, so a deploy that
  ships new models or rules keeps the live systems. `sources.generativeSystems`
  carries the followed version, and sightings are reclassified when the table
  changes.
- **Held changes:** a system's `slugged` change, since slugs are client ids
  and frozen once published, and `scheme-deleted`. The service keeps serving
  the previous table until an operator accepts the current state through
  `POST /api/follow/resolve`. A system that disappears from the vocabulary drops
  out of picker scopes. The model labels remain available for credit matching.
- **Progress** goes to `/api/subscribers/provenance-mcp/progress` as a heartbeat.
  The service advances its cursor only after a changed table is published.
  `GET /api/follow` shows the cursor,
  the last tick, the last error and any hold.

The originator census and crosswalk, credit, and the fallback models and
systems are regenerated with `scripts/build_match_table.py` and shipped with a
deploy.
Details are in [handoff-from-terminology-mcp.md](handoff-from-terminology-mcp.md).

## Following models.dev

`src/models.ts` downloads models.dev's `api.json` once a day, and on demand with
`POST /api/models/sync`. It checks hourly whether a sync is due, so a failure is
retried within the hour. That includes a sync that was saved but whose table
rebuild failed. The rows are stored in the database, and the runtime table uses
them unless the committed table is newer. Kept rows (below) that only one of the
two has are served as well. A deploy that changes the committed rows or the
census makes a sync due at once.

- **Added automatically:** a model that a census company lists itself, isn't
  deprecated, writes text and can use tools. That leaves out embeddings, image
  and speech models. Names that move between models ("latest") are left out too.
  The entry is offered in the company's active systems, found through
  `crosswalk`, except systems with a curated list.
- **Local entries:** one added by hand before models.dev listed the model gets
  its id when the names match, ignoring capitals, spaces and hyphens, or when its
  `localModel` is the id without the provider. Entries that share a `localModel`
  are linked together. Each keeps its label. Any other name clash is reported.
  This looser comparison is the sync's own: credits still match names with `N`.
- **Builds:** some names end in the date of a build ("DeepSeek V4.1 Flash 1214",
  "GPT-4o (2024-11-20)"). The catalog has one entry for each version, labelled
  without the build, so another build adds no entry and an id that moves to one
  causes no notice. The admin list and the public page show the current build
  beside the entry (`src/builds.ts`). A label that names a build itself means
  that build only.
- **Kept:** a census company's row, or any row a catalog entry uses, stays after
  models.dev drops it, marked `delisted` with the date. Being dropped is not
  proof of retirement and carries no date, so retiring stays a person's decision.
- **Never added again:** a model that someone deleted, or moved an entry away from.
- **Refused:** a download that fails, isn't a catalog, or lists fewer than half
  as many models as before, in total or for one census company. The last good
  copy stays. An operator can accept it anyway.
- **For a person** (`attention`, on the admin page's Status tab): delisted
  models, name clashes, new companies, and models that models.dev lists for a
  product whose offers are curated. Only a company with its own models.dev list,
  or one that is already a vendor in `generative-systems`, is flagged. When its
  rows name no lab, a newly listed provider counts as a company if most of its
  rows are like that. A reseller's rows mostly name the labs they came from.
  Two more notices never change the entry themselves:
  - a local entry whose name or local id is listed only in rows the sync doesn't
    link: a reseller's, those of a company outside the census, or its own
    company's row for a model that isn't added, such as a deprecated one. There
    is one notice for each entry, and none for a moving "latest" id;
  - an id that models.dev has given another name, which can mean its maker moved
    it to a newer version. A label that is only shorter than the name is not
    reported, unless a sync saw the name change. A new build is not reported
    either, unless the label names another one.

## Out of scope here

- App policy: what earns credit, write domains, audit storage.
- Document bylines and other document fields, such as CC's lesson bylines. The
  provenance editor is in scope ("Editor").
- `ai-disclosure`: statement, placement, technical note (iasp-build).
- Phase 3 `roles` and `extent`. These are deferred; when they arrive they are
  optional contributor fields defined here.

## Decisions

| Date | Decision |
|---|---|
| 2026-11-25 | Models are models.dev vendor ids. We keep no model vocabulary. Bare ids and display names resolve to the maker. |
| 2026-11-27 | `generative-systems` is the single source for systems and providers. `generative-models` was soft-deleted at version 677. |
| 2026-11-27 | provenance-mcp owns check-ins, sightings, `resolve` and the shared stamp core. Agents never call provenance tools. |
| 2026-11-27 | The shared package is TypeScript, published here as data plus fixtures. The Python port lives in iasp-build, not on PyPI. (Superseded 2026-11-28: the TypeScript rules are the service's internals.) |
| 2026-11-27 | Keep the Claude-family rule for stamping. The scheme keeps both `claude` and `claude-code`. |
| 2026-11-27 | The central editor in provenance-mcp holds the model overlay, credit templates and sightings review. |
| 2026-11-27 | Credit templates are canonical. Local override only when absolutely necessary, explicit and logged. Parse rules stay app-local and frozen. |
| 2026-11-27 | (a): the match table maps overlay labels ↔ models.dev ids both ways, so CC's stored picker labels need no migration. |
| 2026-11-27 | provenance-mcp's design doc is canonical for everything shared. iasp-build's copy shrinks to its own parts. |
| 2026-11-27 | The service runs on the LAN behind Cloudflare Access, like terminology-mcp: Node 22, TypeScript, systemd. A Cloudflare MCP Server definition points at it, and it joins the Authoring MCP Portal. (Storage moved from SQLite to Postgres on 2026-11-28.) |
| 2026-11-27 | Agents get one tool, `probe_mcp_client`, moved from CC, for calibrating client identification. Stamping is never an agent tool call. |
| 2026-11-28 | Provenance is a service, not an embedded package. Write servers that agents connect to directly call `POST /api/stamp`. Read-only apps and portal-fronted servers don't stamp. A self-hosted aggregating portal was rejected. |
| 2026-11-28 | Client identification ranks the Access-attested OAuth redirect URI first, then clientInfo, `_meta` keys and user agent. |
| 2026-11-28 | Raw client ids map to systems in provenance-mcp, never as vocabulary alternative labels. A reviewed `newSystem` may be proposed (explicitly, never automatically) as a provisional term. `generative-systems` gets `proposalSource: optional`. John confirms in the editor. |
| 2026-11-28 | provenance-mcp follows `generative-systems` and serves a runtime table with live systems. |
| 2026-11-28 | Storage is the cluster's Postgres: the `provenance` database and role on postgresql.localdomain. The superuser URL is used only to create them. Existing SQLite data was imported once. |
| 2026-11-28 | No copies: apps on the cluster query the service live (`/api/credit`, `/api/stamp`, `/api/identify`, `/api/match-table`). iasp-build drops its vendored table and Python port, and builds call `/api/credit`. |
| 2026-11-28 | Client rules move into the service's database, like the overlay, and the admin page drafts them from probes. A client name equal to a system's slug or label identifies it without a rule. |
| 2026-11-29 | Picker offers are edited per system or by model assignment. Only recorded offers are served to pickers. The complete alias catalog remains available for credits. Retiring a model removes it from pickers and keeps its maker. |
| 2026-12-05 | `/api/edit`'s and `/api/stamp`'s `storeKind` store kind explicitly, opt-in, for apps that render bylines with no lookups (Concept Clusters). Kind stays derived by default and a row with no kind stays valid. (John) |
| 2026-12-05 | The editor stores a saved row as the credit line prints it, and `options.normalize` does so for every row, so an app can render stored names verbatim and match `/api/credit` (Concept Clusters' slim byline renderer). The canonical label drops the family maker name ("Claude Code (Opus 5.5)"), as stamp already wrote it. (John) |
| 2026-12-05 | The provenance editor moves into the service (`POST /api/edit`), generalised from Concept Clusters' editor with options for what was app-specific (`modelForm`, `mixedDefault`, `suffixes`, `collapseFamilies`). Apps keep their policy, storage and document bylines. Families come from client rules' `creditAs`. (John) |
| 2026-11-29 | A generative-systems provider joins a models.dev id only through `crosswalk`, including pairs whose strings match. The originator census in `data/makers.json` is a judgment for one models.dev snapshot: `asOf` must match the snapshot date. A provider is omitted only when its rows are not that company's own models. |
| 2026-12-29 | Models follow models.dev daily instead of waiting for a rebuilt snapshot. The census is reviewed when a new company appears, not for every snapshot. Retirement and curated lists stay manual. (John) |
| 2026-12-29 | Model choices are counted where they are made, in the editor. Tracking usage through saves, edits and deletes was rejected: that belongs to the app that holds the document. (John) |
| 2026-12-29 | iasp-build keeps its Python port and a saved match table as a fallback, for people who install it without this service. Builds still ask `/api/credit` first. Supersedes the iasp-build part of "No copies" (2026-11-28). (John) |
| 2026-12-31 | The catalog tracks versions, not builds. The current build is an annotation in the lists. (John) |

## Open questions

1. *(Settled 2026-12-05.)* System families come from the client rules'
   `creditAs` ("Families"). CC's other `family` values (`codex` → `chatgpt`,
   `gemini-cli` → `gemini`) changed no credit and are not carried over. Stamp
   still names the Claude family in a constant; it can read the families when
   a second family needs it.
2. **The " AI" / " CLI" tail.** CC accepts three forms of a written name:
   - an exact label;
   - `label (…)`;
   - `label` followed by exactly ` AI` or ` CLI`, so "Gemini AI" is Gemini.

   CC has no other prefix matching. Should the third form become a canonical
   rule, or be dropped?

   CC checks labels in registry order, which gives a bug: "Gemini CLI" matches
   Gemini through the ` CLI` tail before the exact `gemini-cli` label is
   reached (confirmed by the CC session on 2026-11-27). If the tail is kept, every
   exact and alt-label match must be tried first. The fixture
   `cli-label-is-its-own-system` pins "Gemini CLI" → `gemini-cli` either way.
   The CC fix rides along with step 4.
3. **Microsoft Copilot.** Wikidata discovery found Microsoft Copilot
   (Q116793893) and Copilot for Microsoft 365. Our `copilot` system is GitHub
   Copilot. Should either be added to the scheme? That's John's call, via
   terminology-mcp.
4. *(Settled 2026-11-28.)* Apps query `GET /api/match-table` live; nobody
   vendors it.
5. *(Settled 2026-11-28.)* The editor is `/admin` on the service. Storage is
   the cluster's Postgres.
6. **Named attribution through the portal.** Should clients that come
   through the portal be named? One way is "configured identity": a separate
   portal per client kind, whose server definitions carry a client tag in the
   upstream URL (for example `/mcp?via=claude-web`). That tag is set by
   infrastructure, so it's more trustworthy than anything a client declares.
   It costs one portal per client kind, plus a separate server definition per
   portal (registrations are per server definition), and it's untested whether
   a server definition's path or query reaches the upstream server. The
   alternatives are direct connections for write servers, or provenance-mcp as
   a self-hosted aggregating portal. Unnamed attribution was rejected (John,
   2026-11-28).
