# Migration from Concept Clusters (2026-11-27)

> **Revised 2026-11-28:** CC does not embed a shared package. It calls
> provenance-mcp's `POST /api/stamp` from `stampDocumentAssistanceFromMcp`
> (docs/DESIGN.md, "Stamping service"). The generic logic listed below now
> lives in the service (`src/rules/`); CC keeps its credit policy, its
> document editors, legacy byline parsing and its audit table. Step 4 then
> removes `mcpClientIdentity.js` fingerprints, `authoringHosts.js` and the
> model-suggestion list in favour of the service and its match table.

What moves from Concept Clusters (CC) into provenance-mcp and the shared
package, and what stays behind. The CC session read its own code to produce
this. Paths below are relative to the `concept-clusters` repo.

**Motif (John):** the write-domain server stamps the agent at the MCP
invocation boundary. The agent never calls a provenance tool.

## Ground rules from CC

- Never edit CC files from provenance-mcp. CC makes its changes as a branch
  and PR in its own repo, and we tell it before we need one.
- A stamping change only goes live after a `wrangler deploy` of the hosted MCP
  worker, which serves every client. Merging alone changes nothing live.
- `modules/mcpClientIdentity.js` and `modules/authoringHosts.js` are the files
  that step 4 (CC follows `generative-systems`) replaces.

## Where things live in CC

| Concern | File |
|---|---|
| Protocol fingerprints (`HOST_FINGERPRINTS`, `identifyMcpAssistanceClient`, `observedMcpClientLabel`) | `modules/mcpClientIdentity.js` |
| id → {system, provider, family} display labels; name prefix matcher | `modules/authoringHosts.js` |
| Offline model snapshot (`AUTHORING_MODEL_SUGGESTIONS`) | `modules/authoringModelSuggestions.js` |
| Runtime model list from D1, merged in (`D1ModelSuggestionRepository`, via `provenanceSettings()`) | `hostedMcpAuthoringServer.js:725` |
| Contributor and collaboration logic | `modules/authoringProvenance.js` |
| Byline templates and parse regexes (`settings.credit`) | `authoringSettings.js` |
| Stamp record shape (`buildAssistanceStampRecord`), persistence (`persistAuthoringAssistanceStamp`) | `authoringAssistanceLog.js` |
| Credit-worthy domains (`CREDITED_WRITE_DOMAINS`) | `authoringChangeScore.js` |
| Audit table `draft_assistance_stamps` | `d1/migrations/0008`, Postgres twin in `postgresDraftRepository.js` |

The models.dev snapshot replaces the D1 model list, together with CC's
`canonicalModelLabel` mapping from client slugs to picker labels.

## Settings coupling

Most `authoringProvenance.js` functions take `settings = AUTHORING_SETTINGS`,
but they only read `settings.hosts`, `settings.modelSuggestions` and
`settings.credit`. If those three become injectable config, most of the module
moves over unchanged.

## Generic: goes into the shared package

- Vocabularies for collaboration, kind, reasoning and switches, plus the `normalize*` functions.
- `stripClientTierLabelsFromModel`.
- Split, format and strip of generative contributor labels. The ` (model…)` tail is handled here.
- `generativeHostKey`, `inferContributorKind`.
- expand, compact and coerce of contributors; `normalizeAuthoringProvenance`; `validateAuthoringProvenance`.
- The upsert family (`upsertProvenanceContributor`, `upsertGenerativeProvenance`,
  `upsertHumanProvenance`), plus `inferCollaboration` and `reconcileCollaboration`.
- `contributorsByKind`, `renderProvenanceL1`, `renderProvenanceL2`.
- `UNIDENTIFIED_GENERATIVE_SYSTEM` and its is/sole/unidentified helpers.
- The Claude-family rules: `isClaudeFamilyContributor`, `claudeFamilyStampSystem`,
  `claudeRowKey`, `hasClaudeRow`. They exist because claude.ai web reports
  itself as `claude-code`. The frame therefore credits "Claude", and only the
  editor marks "Claude Code". Every write server will hit this.
- From `mcpClientIdentity.js`: `identifyMcpAssistanceClient`, `observedMcpClientLabel`, `HOST_FINGERPRINTS`.
- From `authoringAssistanceLog.js`: `buildAssistanceStampRecord`.

### Proposed stamp-core API

The package exports a stamp core that takes a **precomputed `creditWorthy`
boolean** and does the identity → upsert → record work. Each write server keeps
its own policy for computing `creditWorthy`. CC's policy: role `drafted`, or
`edited` with `substantial=true` in a `CREDITED_WRITE_DOMAINS` domain.
Classification and admin saves never earn credit.

## Puzzle-bound: stays in CC

- `canonicalizeDocumentProvenance`, which folds legacy `learningIntroduction.credit` bylines through `parseLessonCredit`.
- The `apply*` document editors (`identifyUnnamedGenerativeContributor`,
  `applyGenerativeContributorModel`, `applyProvenanceCollaboration`,
  `applyProvenanceClientSetting`, `applyClaudeRowEdits`, `applyReviewedBy`),
  plus `resolveLessonByline`, `listGenerativeContributorsForEdit` and `normalizeReviewedBy`.
- `assistanceStampScopes`, CC's write domains.
- The credit gate inside `stampDocumentAssistanceFromMcp`.

## How CC identifies the client

`identifyMcpAssistanceClient` checks these sources in order:

1. `clientInfo` from the per-request envelope key
   `io.modelcontextprotocol/clientInfo` (2026-07-28 protocol). It falls back
   to `server.getClientVersion()`, the initialize `clientInfo` that 2025-era
   clients send. Matching is on `name` and `title`.
2. Request `_meta`. Copilot is recognised by `vscode.conversationId` and `vscode.requestId`.
3. The HTTP user-agent. `Claude-User` with no matching `clientInfo` maps to Claude web.

Model and reasoning hints are observations, not attestations:

- Codex: `_meta["x-codex-turn-metadata"]` gives the model and `reasoning_effort`.
- Muse Code: parsed from the `clientInfo` name (`muse-…-contributor · model …`).
- Lowest trust: a self-declared `clientInfo.model`, for example from CC's
  `tools/mcp-call.mjs` via `CONCEPT_CLUSTERS_MCP_CALL_CLIENT_MODEL`. An
  observed model always wins over a declared one.
- Everyone else, Claude included, sends no model.

`probe_mcp_client` is the calibration tool: it logs a raw frame.

An unrecognised client returns `null` and never enters bylines. A
credit-worthy write gets the unnamed "generative assistance" contributor, but
only when nothing generative is on record yet. The raw name goes to the audit
through `observedMcpClientLabel`. **That observed label is the sightings feed.**

## Audit

`draft_assistance_stamps` stays in CC as the system of record. It is
draft-keyed and owner-scoped, and the drafts review page reads it
(`localDraftReview.js:2383` → `listAssistanceStamps`).

Addition: a fire-and-forget forward from `persistAuthoringAssistanceStamp` to
provenance-mcp, carrying:

- unidentified records, as sightings;
- optionally every record, for a cross-app view. provenance-mcp is **not** the
  system of record.

The same function already writes a hosted Analytics Engine summary row.

## Decisions (John, 2026-11-27)

- **Keep the Claude-family rule** in the shared package. claude.ai web reports
  itself as `claude-code`, so automatic stamping credits "Claude", and only an
  editor upgrades it to "Claude Code". The scheme keeps `claude` and
  `claude-code` as separate systems.
- **Package shape is option A:**
  - The core is a TypeScript package, housed in its own repo or in
    provenance-mcp, not in any one app.
  - A build step generates a language-neutral JSON match table from
    `generative-systems` and a models.dev snapshot.
  - Shared conformance fixtures test it.
  - iasp-build gets a small Python matcher that reads the same table and must
    pass the same fixtures.

## Central editor in provenance-mcp (John, 2026-11-27)

provenance-mcp hosts one shared editor, so apps don't each build their own.
It replaces CC's `/admin/model-suggestions` page (`modelSuggestionsAdminPage.js`,
with D1 `authoring_model_suggestions` and the freeze into
`authoringModelSuggestions.js`).

It edits:

- **A model overlay on models.dev,** not a model vocabulary. It holds:
  - which models the pickers offer;
  - display labels;
  - local exceptions for models models.dev doesn't have yet.

  Every entry either references a models.dev `provider/id` or is explicitly
  flagged as a local exception. Exceptions should be retired once models.dev
  lists the model. CC's current list includes "Composer 2.5", an example to check.
- **Sightings review:** for each unknown client name, propose a new system to
  `generative-systems`, propose the raw name as an alt label, or ignore it.
- **Credit templates,** canonical and normative across apps: the byline
  templates and parse regexes now in CC's `settings.credit`, e.g. "By {hosts},
  with editorial direction by {author}", "Drafted with {hosts}", "By {author}".
  An app may override locally **only when absolutely necessary.** The override
  must be explicit and visible: it is declared by name in the app's config,
  logged at build or stamp time, and never silent.

It does **not** edit systems or providers. Those stay in terminology-mcp's
editor, the single source.

**Output:** the edited state is published as the versioned match table, with
the generative-systems version and log, the models.dev snapshot date, an
overlay revision and the schema version. CC reads it at runtime, and its D1
model table and admin page go away in step 4. iasp-build refreshes its vendored copy from it.

### Credit config is split three ways (from CC, 2026-11-27)

CC's `parseLessonCredit` (`generativeAssistance.js:97`) walks
`settings.credit.accept` in order and stops at the first match. The rules, in
order: `directed`, `legacyAssist` (author and hosts reversed), `compact`,
`draftedOnly`, `assistedBy`, `humanOnly`. **The order matters:** `humanOnly`
stays safe only because it runs last and its `[^,;]` excludes commas and
semicolons. The parsed hosts feed contributor recognition, so changing the
wording would break recognition of stored lesson bylines.

| Part | Owner | Contents |
|---|---|---|
| Render templates | **Shared, canonical** (central editor) | `directed`, `compact`, `draftedOnly`, `humanOnly`; `preferred`; `maxLength` |
| Legacy parse rules | **CC-local, frozen** | the accept list: `legacyAssist` and `assistedBy` (no template, parse-only) plus one parse pattern per historical wording of each template |
| Per-app values | each app | `defaultAuthorName`, `exampleHost`, `exampleAuthor` (schema and guidance text only) |

Rule: a parse rule describes data that has already been written, so it never
follows a template change. When a shared template's wording changes, each app
that parses stored bylines adds a frozen parse rule for the old wording and
leaves existing rules alone.

### Consumers of CC's D1 model list (step 4 scope)

1. `hostedMcpAuthoringServer.js` `provenanceSettings()`.
2. `localDraftReview.js:180` → `draftReviewPage.js` picker (`modelSuggestionsForHost`, `canonicalModelLabel`).
3. `localAuthoringWorkspace.js`, through the D1 or Postgres repository.
4. The Postgres tables `authoring_model_suggestions` and `…_catalog`
   (postgres/migrations 0001 and 0002), plus `tools/copy-authoring-to-postgres.mjs`.
5. Freeze: `contentFreezePlan.js`, `contentFreezeApply.js`
   (`replaceAuthoringModelSuggestionsSource`), `freezePublicationService.js`
   and `authoringAdminIndex.js`. Freeze kind `modelSuggestions` goes away.
6. `localDevHttp.js`, which routes `/admin/model-suggestions`.
7. `mcpClientIdentity.js` `stampDocumentAssistanceFromMcp`, where
   `canonicalModelLabel` turns Codex slugs into picker labels **before
   stamping**. That is a matching dependency, not only a picker one.
8. D1 migrations 0014 and 0035, and the tests (`tests/model-suggestions.mjs`,
   `tests/worker/model-suggestions.test.ts`, the run.mjs and Postgres wiring).

Step 4 constraints:

- **Offline fallback:** CC needs a vendored copy of the match table, or a
  cache, that it can read without network access. It replaces the frozen
  `authoringModelSuggestions.js` snapshot.
- **Stored model strings are picker labels** (e.g. "Claude Opus 5", "GPT-5.6
  Sol"), not models.dev ids. Decide before cutover:
  - (a) the match table maps both ways (label ↔ `provider/id`);
  - (b) CC migrates its stored strings.

  Recommendation: (a). Overlay labels act as aliases of models.dev ids.
  Resolving display names to the maker is already required for author-written
  names, so (a) costs little, and CC can migrate lazily or never.

## Agreed with iasp-build (session `8b`, 2026-11-27)

- **The package is canonical in provenance-mcp.** It publishes its matching
  data and rules as plain data:
  - the generative-systems snapshot format;
  - the maker-provider list;
  - the collaboration enum and its validation rules;
  - credit templates;
  - the trimmed models.dev snapshot shape.
- **Conformance fixtures** in `conformance/*.json` cover:
  - name → system slug: labels, alt labels, case, the ` (model…)` tail,
    retired terms, and providers never matching;
  - model → models.dev provider/id: exact qualified id, bare id resolving to
    the maker rather than a reseller, display name, unknown, unlisted;
  - `inferContributorKind`, `inferCollaboration`, `validateAuthoringProvenance`;
  - `renderProvenanceL1`.
- **The Python port lives in iasp-build,** not as a PyPI package. That was
  briefly proposed and then withdrawn on 2026-11-27.
  - iasp-build vendors the match table and fixtures as its own package data.
  - Its pytest suite runs the fixtures, and a drift check compares the
    vendored copy with ours.
  - A vocabulary refresh ships with an iasp-build release.
- **Match table metadata:**
  - the generative-systems `version` and `log`;
  - the models.dev snapshot date;
  - the table schema version.
- **What `resolve` and the matcher return:**
  - system slug and display label (prefLabel), and term status
    (active/retired; retired still matches);
  - normalized models.dev `provider/id` and the model's display name;
  - provider and maker display labels;
  - match method: `label`, `altLabel`, `modelId`, `modelName` or `unresolved`;
  - an explicit unlisted/unknown result, never null.
- **Default collaboration for mixed lists is a parameter:** `humanPrimary` in
  manuscripts (iasp-build, iasp-mcp), `aiPrimary` in CC. The fixtures do not
  fork per app.
- **JS only:** stamps, upserts, client fingerprints and the Claude-family
  frame rules. Those only apply to MCP frames; a written "Claude Code" still
  matches `claude-code`.
- **Two provider namespaces,** published as separate lists:
  - `generative-systems` provider slugs: anthropic, openai, google, microsoft,
    meta, z-ai, cursor, kilo-code;
  - models.dev maker ids: anthropic, openai, google, xai, meta, zai,
    moonshotai, deepseek.

  There is no implied mapping between the two (e.g. `z-ai` vs `zai`). If
  credit lines ever need to join them, add an explicit crosswalk with fixtures.
- **Design doc ownership:**
  - provenance-mcp becomes canonical for everything shared: the provenance
    shape, vocabularies, matching, collaboration and check-ins.
  - iasp-build's AI Disclosure.md shrinks to its own parts: phase 1
    `ai-disclosure`, snapshot vendoring, the Python port, and the iasp-mcp
    transition.
  - iasp-build trims its copy only after ours exists.
- **iasp-build phase 2** waits for the first conformance file.
- CC has nothing in flight. The branch `fix/provenance-shows-in-draft-diff` is stale; ignore it.
