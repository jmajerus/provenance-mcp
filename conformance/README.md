# Conformance fixtures

These fixtures are **normative**. Every implementation of the shared
provenance rules must pass them: the TypeScript package here, iasp-build's
Python port, and any later one. If [../docs/DESIGN.md](../docs/DESIGN.md)
and a fixture disagree, the fixture wins and the prose gets fixed.

Fixture set version: **4** (2026-11-29; set 1 was 2026-11-27). Match table schema: **1**.

- Set 2 adds provider alternative labels (`providers[].altLabels`), which count as provider names.
- Set 3 adds the `modelMakerMismatch` warning for provider-bound systems (`systems[].sets` contains `provider-bound`).
- Set 4 adds `crosswalk`, the only join between a generative-systems provider slug and a models.dev maker id. Same-string pairs are listed too.

## Files

| File | Area | Function under test | Python port |
|---|---|---|---|
| `table.json` | — | The frozen match table every case runs against | yes |
| `match-system.json` | `matchSystem` | `resolve(contributor)`: the `kind`, `system` and `warnings` parts | yes |
| `resolve-model.json` | `resolveModel` | `resolve(contributor)`: the `model` and `warnings` parts | yes |
| `kind.json` | `kind` | `resolve(contributor)`: kind derivation and explicit `kind` | yes |
| `collaboration.json` | `collaboration` | `inferCollaboration(contributors, {mixedDefault})` and `validate(provenance, {authors?})` | yes |
| `credit-line.json` | `creditLine` | `renderCreditLine(provenance, params)` | yes |
| `stamp.json` | `stamp` | Stamp core. **Not written yet:** it waits on how system families are modelled (DESIGN.md, open question 1) | no |

### `table.json`

A match table in schema 1, frozen for the fixtures. Cases must not move when
the live vocabulary does. It was built on 2026-11-27 from:

- `generative-systems` at version 695;
- a subset of models.dev from the same day;
- a sample overlay taken from Concept Clusters' picker labels.

Entries with `"fixture": true` are synthetic and exist only to exercise a rule:

- `fixture-retired`: a retired system with alternative labels;
- `fixture-shared-1`: a bare id listed under two makers.
- the alternative label "Zhipu AI" on the `z-ai` provider (set 2);
- `sets: ["provider-bound"]` on claude, claude-code, chatgpt, gemini, gemini-cli, muse and muse-code (set 3), as in the live scheme.
- `crosswalk` (set 4), including `z-ai` → `zai`. `fixture-bound-zai` and `fixture-unmapped` exist only to exercise that join.

Refreshing the table is a breaking change to the fixture set.

## Case format

```json
{
  "area": "matchSystem",
  "cases": [
    { "id": "label-exact", "note": "…", "input": { … }, "params": { … }, "expect": { … } }
  ]
}
```

- `id` is unique within its file and stable. Never reuse a retired id.
- `note` explains the rule. It is not compared.
- **`expect` is a subset match.** Every key present in `expect` must equal the
  actual value, recursively. Keys absent from `expect` are not checked.
- `warnings` and `errors` arrays are compared **as sets, exactly**: no
  missing codes and no extra ones.
- `null` in `expect` means the actual value must be `null`.

Inputs by area:

| Area | `input` | `params` |
|---|---|---|
| `matchSystem`, `resolveModel`, `kind` | `{ "contributor": <string or object> }` | — |
| `collaboration` (infer) | `{ "contributors": [...] }` | `mixedDefault` |
| `collaboration` (validate) | `{ "provenance": ... }` | `authors` (optional list of author names) |
| `creditLine` | `{ "provenance": ... }` | `mixedDefault`, `preferred`, `maxLength`, `templates` (local override), all optional |

## Rules

### Normalisation

`N(s)` trims the string, collapses each run of whitespace to one space, and
lowercases it. Every comparison of names, labels, ids and model names is
done on `N`.

### System matching

For a contributor `name`:

1. If `N(name)` equals `N` of a system's `label` or of one of its
   `altLabels`, the system matches with match `label` or `altLabel`. A label
   wins over another system's alt label.
2. Otherwise, if `name` matches `^(.+?)\s+\((.+)\)$`, split it at the first
   ` (`. `base` is the text before; `tail` is the text between that and the
   final `)`, nested parentheses included. If `base` matches a system as in
   step 1, that system matches.
3. Otherwise the system is unresolved:
   - if `N(base)` (or `N(name)` when there's no tail) equals a provider's
     label, one of its `altLabels`, or its slug, add `providerNotContributor`;
   - else, if there was a tail, add `generativeTailUnknownName`.

Only systems match: providers never do, and a slug is not a label.
Retired systems match and add `retiredSystem`. There is no prefix or partial
matching.

**Pending, not in this fixture set:** Concept Clusters also accepts a bare
` AI` or ` CLI` tail, so "Gemini AI" is Gemini. Whether that becomes a shared
rule is DESIGN.md open question 2. If it does, every exact and alt-label
match is tried before any tail match. Then "Gemini CLI" stays `gemini-cli`,
as the case `cli-label-is-its-own-system` requires. CC currently gets that
case wrong, because it checks labels in registry order.

### Kind

- An explicit `kind: "human"` gives kind `human`. The system is cleared, with
  match `kindOverride`, even when the name matched.
- An explicit `kind: "generative"` on an unmatched name gives match
  `kindOverride`. On a matched name, it changes nothing.
- An explicit kind suppresses `generativeTailUnknownName`.
- Otherwise kind is `generative` when a system matched, else `human`.
- "generative assistance" is not a system. The unnamed contributor must be
  stored with `kind: "generative"`.

### Model resolution

The model string is `contributor.model` when present, otherwise the tail. An
explicit `model` wins over a tail. `written` is that string, trimmed.

1. No model: match `none`.
2. **If it contains `/`,** it is a qualified id and must exist exactly. If
   found, match `providerId`. A reseller-qualified id such as
   `azure/gpt-6-sol` is kept as written and has `maker: null`. If not found,
   it does not fall through: the model is unresolved with `unknownModel`, or
   has match `unlisted` with no warning when the contributor sets `unlisted: true`.
3. **Bare id:** compare it with the id part of every row.
   - exactly one maker row has it: match `modelId`;
   - two or more maker rows have it: unresolved, `bareIdAmbiguous`;
   - only rows whose provider is outside this table's originator census have it: unresolved, `bareIdNoMaker`. A provider outside the census is not the originator of those rows. A deprecated model whose provider is in the census still resolves, with that maker. `status` is not read.
4. **Display name:** compare with the `name` of maker rows only, first as
   written, then as `"<label> <model>"` for the system's label and then each
   label in its family (DESIGN.md, "Families"). That second form restores
   prefixes stripped by Concept Clusters, as in "Claude (Opus 5.5)" and
   "Claude Code (Opus 5.5)". Match
   `modelName`. A name shared by two or more maker rows does not match at this step.
5. **Catalog alias:** compare with alias labels in the same two forms. The
   schema 1 fixtures store aliases in `overlay`. Schema 2 stores them in
   `modelAliases` and uses `overlay` for system picker offers. Match
   `overlayLabel`. A local alias gives `id: null`, `local: true`, and
   `pickerLabel` set to the alias label, with no warning.
6. Otherwise the model is unresolved: match `unlisted` with no warning when the
   contributor has `unlisted: true`, else match `unresolved` with `unknownModel`.

**Provider-bound systems.** When the matched system's `sets` contains
`provider-bound`, the system officially runs only its provider's models. The
provider joins a maker only through `crosswalk`. If all of the following
hold, add `modelMakerMismatch`:

- `crosswalk` maps the system's `provider` to a maker id;
- the resolved model's `maker` is known;
- the two maker ids differ.

It's a warning only; the result is otherwise unchanged. No warning when the
provider is unmapped, or when the maker is null (reseller-qualified ids,
unresolved models, local exceptions).

A model that resolves ignores `unlisted`. So do `bareIdNoMaker` and
`bareIdAmbiguous`: `unlisted` means models.dev doesn't have the model, while
those warnings mean it does and the qualified form is needed. The model is resolved even when the
system is not.

Result fields:

| Field | Value |
|---|---|
| `id` | normalized `provider/id` |
| `name` | the models.dev name |
| `maker` | the row's provider, if it is a maker, else `null` |
| `makerLabel` | the maker's label |
| `pickerLabel` | the first catalog alias whose `model` is `id`, else `null` |
| `local` | `true` only for a local overlay entry |
| `written` | the model string as written |
| `match` | how it matched |

### Collaboration

- **Inference:** humans only → `human`; generative only → `ai`; both →
  `params.mixedDefault`; no contributors → `null`.
- **Validation** returns error codes:

| Code | When |
|---|---|
| `provenanceNotObject` | provenance is not an object |
| `contributorsEmpty` | `contributors` is missing, not a list, or empty |
| `contributorInvalid` | an entry is neither a non-empty string nor an object with a non-empty `name` |
| `kindInvalid` | `kind` present but not `human`/`generative` |
| `reasoningInvalid` | `reasoning` present but not one of `default light medium high extra extraHigh ultra max noThinking` |
| `duplicateName` | two entries with the same `N(name)` |
| `collaborationInvalid` | `collaboration` present but not one of the four values |
| `humanWithGenerative` | `human` with a generative contributor |
| `aiWithHuman` | `ai` with a human contributor |
| `primaryNeedsBoth` | `humanPrimary`/`aiPrimary` without at least one of each kind |
| `reviewedByInvalid` | `reviewedBy` present but not a non-empty string |
| `reviewedByTooLong` | `reviewedBy` longer than 80 characters after whitespace normalisation |
| `authorNotContributor` | an entry of `params.authors` is not a human contributor, once per author |

A missing `collaboration` is not an error.

### Credit line

1. **Collaboration:** use `provenance.collaboration`, or infer it with
   `mixedDefault`, which defaults to `humanPrimary`. If it isn't one of the four
   values, there is no line.
2. **Author list:** human contributors' names, as written and trimmed, in order.
3. **Hosts list:** generative contributors in order. Drop "generative
   assistance" if any named generative contributor is present. Each byline name is:
   - the label: the system label, or for an unmatched name, the tail's base
     (or the whole name when there's no tail);
   - the model display: `pickerLabel`, else `name`, else `written`;
   - drop a leading `"<label> "` from the display, trying the label and each
     label in the system's family, longest first; drop the display entirely if
     it equals one of those labels;
   - the result is `"<label> (<display>)"`, or just the label.
4. **Joining:** one item as is; two as `A and B`; three or more as `A, B, and C`.
5. **Template:**

| Collaboration | Both lists | Hosts only | Authors only |
|---|---|---|---|
| `human` | — | — | `humanOnly` |
| `ai` | — | `draftedOnly` | — |
| `humanPrimary` | the `preferred` template | `draftedOnly` | `humanOnly` |
| `aiPrimary` | `aiPrimary` | `draftedOnly` | `humanOnly` |

   Any other combination has no line. `human` uses only the authors, and
   `ai` only the hosts.

6. **Reviewer:** append `; reviewed by <reviewedBy>` (whitespace normalized)
   when `reviewedBy` is valid.
7. **Length:** if the line is longer than `maxLength`, drop the reviewer
   suffix. If it's still too long, there is no line.

`params.templates` is a local override. It is merged over the table's
templates, and callers must log it (DESIGN.md, "Credit templates").

Two optional parameters, both off by default and not yet in the fixtures
(they are tested in `test/edit.test.ts`):

- `suffixes`: each byline name ends its parenthesis with the contributor's
  reasoning and switch labels, as in "Cursor (Grok 4.6 High Fast)";
- `collapseFamilies`: two or more rows of one family show as one entry where
  the first stood. The label is the member's when every row is that member,
  else the family root's; the models are the distinct displays in order; the
  suffixes appear only when every row agrees.

The fixture table has no client rules, so it has no families, and the family
steps above change none of its cases.
