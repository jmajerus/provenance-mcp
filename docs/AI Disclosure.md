# Proposal: Contributor Provenance and AI Disclosure

*Status, 2026-11-24:*

- *Phase 1 (`ai-disclosure.statement`) is implemented; see Build Pipeline → AI Disclosure Statement.*
- *Phase 2 (`provenance`) is proposed here, coordinated with iasp-mcp and terminology-mcp.*
- *Phase 3 (roles, extent) is deferred.*

## Problem

iasp-build has no general way to record who contributed to a work, human or generative.

- Articles can carry an `articles/<name>.ai.json` sidecar (turn counts, template lines). iasp-build's Ghost export and iasp-mcp's `ai_disclosure` tool read it.
- Books and annexes have only a hand-written disclosure page, or the phase 1 statement.
- Nothing structured or machine-readable is recorded.

There is no adopted standard to implement yet. The principles are settled: AI is not an author, and its use must be disclosed (ICMJE, COPE). But the vocabularies for describing that use are still proposals. So the aim is a **small, provisional format**: one central place for contributors, which can be mapped onto a standard later.

## Design principle: one central contributor record

Contributors are a property of the work, not of AI disclosure. So they live in one top-level `provenance` key, next to the work's other metadata. Each new need is a field on a contributor entry, not a new key or sidecar file. Examples: a model version, a role, or later a translator or illustrator.

AI disclosure is then a view onto `provenance`: a hand-written statement, or a credit line generated from the contributors, printed where the author chooses.

## Reference model: Concept Clusters

Concept Clusters already uses this model in production (`concept-clusters/docs/PROVENANCE-STAMPS.md`, `modules/authoringProvenance.js`). iasp-build adopts its shape and names, so the projects speak the same vocabulary.

What Concept Clusters does:

- **One `provenance` object per work.** It holds an ordered `contributors` list. Entries are bare names or structured `{name, model, reasoning}` entries, and humans and generative systems share the list.
- **Kind is derived, not stored.** A name that matches a known generative system is generative. Any other name is human unless explicitly classified.
- **`collaboration` describes the overall mix.** The values are `human`, `humanPrimary`, `aiPrimary` and `ai`. Validation rejects contradictions:
  - `human` with a generative contributor;
  - `ai` with a human contributor;
  - a `*Primary` mode without at least one of each kind.
- **Credit lines are generated from provenance with templates:**
  - "By {hosts}, with editorial direction by {author}"
  - "Drafted with {hosts}"
  - "By {author}"
  
  `reviewedBy` is a separate human credit, not a contributor.
- **Two records, kept apart.** The document's `provenance` says who contributed. A separate audit record (the "assistance stamp") says what happened in each session, and it never enters the document.

## Phases

| Phase | Records | Honest today? |
|-------|---------|---------------|
| 1 (implemented) | `ai-disclosure.statement`: prose and where to print it | Yes. It states what is known. |
| 2 (this proposal) | `provenance`: which systems and models took part, and the overall collaboration mode | Yes. Naming the systems used and the overall balance needs no per-passage record. |
| 3 (deferred) | Per-contributor `roles` and `extent` | Only once contributions are recorded as work happens |

## Phase 2: `provenance`

Set it wherever other metadata lives: the book's `metadata.yaml`, an annex's metadata file, or an article's YAML front matter.

```yaml
author: ["John Majerus"]

provenance:
  collaboration: humanPrimary
  contributors:
    - "John Majerus"
    - { name: "Claude", model: "anthropic/claude-opus-5-5" }
    - "Codex (gpt-6-sol)"                    # bare vendor id, resolved via models.dev
    - { name: "Cursor", model: "xai/grok-4.7" }
    - { name: "NewTool", kind: generative }  # not in generative-systems yet
  reviewedBy: "Jane Editor"                  # optional, human credit, not a contributor
```

| Field | Meaning |
|-------|---------|
| `collaboration` | `human`, `humanPrimary`, `aiPrimary` or `ai`, with Concept Clusters' validation |
| `contributors` | Ordered list of names, or `{name, model?, reasoning?, kind?}` entries. Humans and generative systems mix freely. |
| `contributors[].model` | The vendor's own model id, ideally qualified by provider as models.dev writes it (`anthropic/claude-opus-5-5`). A bare id (`gpt-6-sol`) or a display name (`Claude Opus 5.5`) is accepted and resolved to the maker. |
| `contributors[].unlisted` | Optional `true` for a model that models.dev doesn't list yet; it silences the warning |
| `contributors[].kind` | Optional `human` or `generative`; it overrides the derived kind |
| `reviewedBy` | Optional human credit, kept separate from contributors |

### Identifiers: reuse, don't maintain

iasp-build should not depend on a hand-curated list of models. Models change monthly, and somebody would have to keep the list current indefinitely. So identifiers come from sources other people already maintain:

| Kind | Identifier | Source | Who maintains it |
|------|------------|--------|------------------|
| **Models** | The vendor's own API id, qualified by provider: `anthropic/claude-opus-5-5`, `openai/gpt-6-luna`, `zai/glm-5.3` | [models.dev](https://models.dev): an open-source catalogue keyed by provider and vendor id, with name, family, release date and status | The models.dev project and its contributors |
| **Systems** (products) | The `generative-systems` slug (Concept Clusters' client id), plus a Wikidata Q-id where one exists | terminology-mcp `generative-systems` (12 systems under 8 providers); Wikidata | Small and rarely changing; Wikidata's community maintains the Q-ids |

Why this endures:

- A vendor model id is the vendor's own name for the model. It stays meaningful even if models.dev disappeared, because vendors keep their ids stable for their API customers.
- Stamps should use the specific id, never a moving alias such as `-latest`.
- Wikidata Q-ids are permanent. They exist today for several systems, for example ChatGPT (Q115564437), Claude Code (Q138457287), Cursor (Q131980386) and GitHub Copilot (Q107435063). They are often missing for recent model versions, which is why models use vendor ids instead.

Collaboration modes are **not** an external vocabulary. Their meaning is validation logic, so the enum lives in the shared provenance JSON Schema, versioned with iasp-build.

**Matching**, done by one small shared matcher against the bundled snapshots:

- **Systems.** The contributor name matches a depth-1 term (a system) of `generative-systems`. Provider terms never match, so "Anthropic" in a list isn't read as a system. Retired terms still match.
- **Models.** The `model` field, or a `"System (…)"` tail, is looked up in models.dev in this order:
  1. an exact `provider/id`;
  2. a bare id, resolved to the model's **maker**, not a reseller. models.dev lists the same id under many providers; `gpt-6-sol`, for example, appears under 24, including Azure and several gateways. Makers are the providers in a short fixed list: anthropic, openai, google, xai, meta, zai, moonshotai and deepseek. That list rarely changes, and it covers every model credited so far. An id with no maker entry warns and asks for the qualified form.
  3. the models.dev display name, case-insensitively, also preferring the maker.
  
  The normalized `provider/id` is what any machine-readable form records.

**Models missing from models.dev.** Coverage is good but not complete. On 2026-11-25 every model credited so far is listed under its maker except two: Cursor's in-house Composer 2.5 (Cursor isn't a models.dev provider) and Muse Spark 2.0 (Meta's entry stops at 1.3). Such a model is kept exactly as written and warns. Setting `unlisted: true` on the contributor entry records that the omission is known and silences the warning. Nobody has to add the model anywhere.

**Fails open, so warn.** An unknown name is read as human, and an unknown model id stays as written. The build therefore warns, but doesn't fail:

- on names that look generative (a `(…)` model suffix) but match no system;
- on model ids or names that models.dev doesn't know, which also catches typos;
- on `collaboration` contradictions;
- on `author` names missing from `contributors`.

Explicit `kind` fixes the first case without waiting for a vocabulary update. A model newer than the bundled snapshot is fixed by refreshing the snapshot.

**Consumption.** iasp-build bundles both snapshots as package data, refreshed at release:

- a trimmed models.dev catalogue: provider, id, name, family, release date, status;
- `generative-systems`, from terminology-mcp's `/api/state`, with its `log` and `version`.

Builds never need the network. An optional refresh script updates both.

### Defaults and naming conventions

- If `collaboration` is omitted, it is inferred: humans only gives `human`, generative only gives `ai`, and a mix gives `humanPrimary`. That default applies to books and articles alike, in iasp-build and iasp-mcp. Concept Clusters defaults a mix to `aiPrimary` because its documents start as agent drafts; this is the one deliberate difference.
- Metadata keys are kebab-case (`ai-disclosure`, `technical-note`). Enum values follow Concept Clusters' camelCase (`humanPrimary`). The legacy `.ai.json` fields stay snake_case (`ai_disclosure`) and are not extended.
- The name `provenance` also appears in iasp-mcp for quote-to-source binding (`provenance-manifest`, a `render_document` result field). The keys differ, so nothing collides. Docs in both repos note the overlap.

### Relation to `ai-disclosure`

`ai-disclosure` keeps what to print and where:

```yaml
ai-disclosure:
  placement: copyright          # copyright | titlepage | inline | none (default)
  statement: |                  # optional; overrides the generated credit line
    ...
  technical-note: "Published via the IASP build pipeline."   # optional
```

| Field | Meaning |
|-------|---------|
| `placement` | `copyright` and `titlepage` for books (phase 1), `inline` for the article disclosure box in Ghost/Markdown output, `none` to print nothing |
| `statement` | Printed exactly as written (phase 1) |
| `technical-note` | A pipeline credit, which isn't attribution. It is printed after the statement, in the same block. |

What gets printed, in order of precedence:

1. `ai-disclosure.statement` from metadata or front matter.
2. The legacy `.ai.json` `ai_disclosure` text, read-only during the transition.
3. A credit line generated from `provenance` with Concept Clusters' templates (wording configurable), when it has generative contributors.
4. Otherwise, nothing.

### Profiles and articles

- A profile's metadata file **replaces** `provenance` rather than merging it, because pandoc does not merge lists. An annex with different contributors sets its own `provenance`; shared entries are repeated.
- Articles use front-matter `provenance` and `ai-disclosure` like any other work.
  - The `.ai.json` sidecar is deprecated and read-only. iasp-mcp's tool would write front matter instead.
  - Its turn-count fields end with it and are not carried into `provenance`.
  - iasp-mcp's front-matter reader is flat `key: value` only, so it needs a real YAML parser first.

## Authors and contributors

"Author" bundles two things that this design keeps apart:

- **Contribution**: who produced the text, structure and ideas. Human and generative contributors can be mixed and matched per work. `provenance` records this.
- **Responsibility and rights**: who approves the final text, answers for errors and conflicts of interest, and holds the copyright. Publishing ethics (COPE, ICMJE) say an AI cannot be an author for this reason. US copyright protects only human authorship; the Copyright Office registers only the human-made parts of a work, and *Thaler v. Perlmutter* (D.C. Cir. 2025) upheld that.

| Metadata | Who | Why |
|----------|-----|-----|
| `author` | Humans | Feeds `dc:creator`, the title page, store listings and copyright notices, all of which carry legal and retail meaning |
| `provenance.contributors` | Humans and generative systems | Credits who took part without claiming authorship for a system that can't take responsibility |
| Generated credit line | Derived | Can lead with either, like Concept Clusters' "By {hosts}, with editorial direction by {author}". It's a credit line, not the author field. |

iasp-build won't stop anyone from putting a generative system in `author`; it is the author's call. But the docs recommend this split.

## Phase 3 (deferred): roles and extent

These need contributions recorded as work happens. They are optional fields on contributor entries, not new keys:

```yaml
provenance:
  collaboration: humanPrimary
  contributors:
    - { name: "John Majerus", roles: [conceptualization, drafting, editing, review] }
    - { name: "Claude", model: "Claude Opus 5.5", roles: [drafting, editing, structure], extent: "F3 G4 E3" }
```

| Field | Meaning | Borrowed from |
|-------|---------|---------------|
| `roles` | What this contributor did (conceptualization, drafting, editing, translation, structure, literature-search, data-analysis, code, ideation, review) | CRediT roles, extended with GAIDeT's delegated tasks |
| `extent` | How much a generative contributor did, e.g. `F3 G4 E3` | Xexéo's Form / Generation / Evaluation facets |

Proposed for Concept Clusters too, so the shared shape grows in both places. If the roles need IRIs, they would be another terminology scheme.

## Audit record: commits

Concept Clusters' assistance stamp corresponds to the commit history in a manuscript repository. Document an `Assisted-by: <model> [tools]` trailer, following the Linux kernel's convention, as the recommended form. It is guidance only and nothing enforces it.

As in Concept Clusters, session-level detail stays out of the work's metadata. The trailers are also the practical way to build the record phase 3 needs.

## Machine-readable output

Nothing is written beside the outputs. Any machine-readable form goes inside them (EPUB package metadata, PDF XMP), and only once there is a target worth writing to.

## What we borrow, and from where

| Need | Source | Status | What we take |
|------|--------|--------|--------------|
| Contributor model | Concept Clusters provenance | In use | `provenance`, `collaboration`, `contributors`, `reviewedBy`, credit-line templates, validation rules |
| Known systems | terminology-mcp `generative-systems`, seeded from Concept Clusters; Wikidata Q-ids | Live | Kind derivation, permanent system ids |
| Model ids | models.dev (vendor API ids by provider) | Open-source, community-maintained | Model matching and validation, with no list of our own |
| What a contributor did | CRediT; GAIDeT (Suchikova et al., *Accountability in Research*, 2025) | Standard (CRediT); peer-reviewed taxonomy (GAIDeT) | Role names (phase 3) |
| How much AI did | Xexéo, "A Faceted Proposal for Transparent Attribution of AI-Assisted Text Production" (arXiv 2604.25346, 2026) | Single-author position paper | Optional `extent` (phase 3) |
| Commit-level record | Linux kernel and Fedora contribution policies | In use | `Assisted-by:` trailer |

Deliberately **not** adopted yet:

- the W3C Community Group `ai-disclosure` HTML attribute (a CG draft, not a W3C standard);
- any schema.org property (none exists; the issue is still open);
- EPUB-specific AI metadata (none found).

## Decisions

- Key name: `provenance`, matching Concept Clusters; the overlap with iasp-mcp is documented.
- Known-systems list: Concept Clusters' list, hosted upstream in terminology-mcp.
- Collaboration modes: in the shared provenance JSON Schema, not terminology.
- Mixed-contributor default: `humanPrimary` in iasp-build and iasp-mcp.
- Grok: Cursor is the system and Grok (by xAI) the separately selected model: `{ name: "Cursor", model: "xai/grok-4.7" }`.
- Spark: Muse Spark, by Meta (`meta/muse-spark-1.3`; 2.0 is not yet in models.dev).
- GLM: by Z.ai, in our usage (`zai/glm-5.3`).
- Model ids: the vendor's own API ids, resolved and validated against models.dev. No hand-maintained model list (2026-11-25).
- Systems: `generative-systems` in terminology-mcp (live: 20 terms, 8 providers and 12 systems), with Wikidata Q-ids where they exist.
- `generative-models` in terminology-mcp (live: 81 terms) is superseded by models.dev. Whether to retire it, delete it or turn it into an automatic mirror is open (see below).

## Open questions

1. **`generative-models`:** retire it, delete it (nothing consumes it yet), or keep it as an automatic mirror of models.dev limited to models actually credited? Asked of terminology-mcp.
2. **Concept Clusters' model picker:** could draw from models.dev, filtered to the providers it offers, instead of its own database table or terminology. This is follow-up work in Concept Clusters.
3. **Placement default:** is `none` right, or should a statement or credit line print on the copyright page by default once set?
4. **EPUB contributor metadata:** EPUB can list contributors (`dc:contributor`) with MARC relator roles, but there is no relator code for a generative system. Should generative contributors appear there with a generic role, or stay out of package metadata until a standard code exists?

## Sources

- Concept Clusters: `docs/PROVENANCE-STAMPS.md`, `docs/AUTHORING-REFERENCE.md` (Provenance), `modules/authoringProvenance.js`, `modules/authoringHosts.js`, `modules/authoringModelSuggestions.js`; D1 tables `authoring_model_suggestions`, `draft_assistance_stamps`
- terminology-mcp: `docs/following-changes.md`; scheme designs from the terminology-mcp session, 2026-11-24
- models.dev, open-source database of AI models: https://models.dev (JSON: https://models.dev/api.json)
- Wikidata item search (e.g. ChatGPT Q115564437, Claude Code Q138457287, Cursor Q131980386, GitHub Copilot Q107435063): https://www.wikidata.org
- Also considered: OpenRouter models API (https://openrouter.ai/docs/api_reference/models; commercial, no stated id-stability policy) and Epoch AI's AI models data (https://epoch.ai/data/ai-models; CC-BY, notable models keyed by name)
- iasp-mcp: `src/ghost.ts` (`AiDisclosureMetadata`, `extractFrontmatter`), `src/mcp.ts` (`ai_disclosure` tool), `src/provenance.ts`
- COPE position statement on authorship and AI tools: https://publicationethics.org/cope-position-statements/ai-author
- US Copyright Office, Copyright and Artificial Intelligence: https://www.copyright.gov/ai/
- *Thaler v. Perlmutter*, D.C. Cir. 2025 (human authorship requirement upheld)
- CRediT contributor roles: https://credit.niso.org/
- GAIDeT overview: https://www.leidenmadtrics.nl/articles/gaidet-a-practical-taxonomy-for-declaring-ai-use-in-research-and-publishing
- `aidisclose` (LaTeX): https://ctan.org/tex-archive/macros/latex2e/contrib/aidisclose/
- Xexéo (2026): https://arxiv.org/html/2604.25346v1
- Linux kernel, AI coding assistants: https://docs.kernel.org/next/process/coding-assistants.html
- Fedora AI-assisted contributions policy: https://docs.fedoraproject.org/ca/council/policy/ai-contribution-policy/
- W3C CG draft, AI Content Disclosure for HTML: https://w3c-cg.github.io/ai-content-disclosure/
- CASRAI on disclosure placement: https://casrai.org/news/disclosing-generative-ai-use-what-to-declare-and-where/
