# Approvals: a person stands by a sentence

*Status, 2026-12-29: draft for review. Nothing here is built. Once accepted, the shared rules move into [DESIGN.md](DESIGN.md).*

IASP's [voice and approval proposal](https://github.com/jmajerus/iasp/blob/main/proposals/voice-and-approval.md) sets the rule: under a person's byline, "I" means that person, and only they can approve the sentence. This document says how this service would record that.

## In brief

1. An agent saves an essay with `publish_to_ghost`. iasp-mcp finds the first-person sentences and asks this service about each one.
2. New sentences go on a list. The agent's result carries one link to it.
3. The person opens the list, signs in, and answers each sentence.
4. The next agent that validates or saves the essay is told the answers. Approved sentences are no longer reported.

Agents get no new tool and no new argument. Nothing is ever blocked: an unanswered sentence is a warning on a draft, and the person still decides whether to publish.

## What has to change here first

**This service promises not to store this kind of data.** Its rule is to keep only what a client says about itself, and never a user or the content of a request. An approval is a person's name beside a sentence from their essay. So this needs a deliberate, narrow exception:

- Approvals have tables of their own. The rule stays as it is for sightings, stamps and probes.
- A person is stored by the name they are credited under. The email that links a sign-in to that name stays in the server's settings, never in the database.
- Only the sentence, the one before it, and the draft's title and link are stored, never the essay.
- Approvals never appear on the public catalog, in the match table or in an export.

**It also adds a third kind of record.** `provenance` says who contributed. A stamp says what an agent did. An approval says what a person stands by. Like a stamp, it never enters the document.

*The alternative* is Concept Clusters, which already has the essays and knows its editor. But it holds only its own catalogue essays and extended lessons, and `publish_to_ghost` also saves essays that belong to neither.

## The answers

| Answer | What it means | What the next agent is told |
|---|---|---|
| **Mine** | I stand by these words | Nothing. The sentence is no longer reported |
| **Reword** | I'd say it like this: … | The new wording, to use as written. It counts as approved, since the person wrote it |
| **Cut** | I don't say this | To remove the sentence |
| **Not me** | Someone else is speaking, or this isn't a first-person sentence | Nothing. The sentence is no longer reported |

**Not me** is new; the proposal has the first three. The check has some false alarms, and without this answer the only way to clear one would be to claim words that aren't yours.

Any answer can be changed or withdrawn. Earlier answers are kept, with their dates.

## What an answer covers

An answer belongs to a **passage**: the sentence, the sentence before it, and any `voice` mark on it (`voice`, `by` and the source). If any of these changes, the passage is new and is asked about again.

- **Ignored when comparing:** spacing, the style of quotation marks, footnote references, citations, and the brackets of span markup. Everything else counts, including emphasis.
- **The first sentence of an essay** has none before it, so the one after it is used. Otherwise a bare "I disagree." approved in one essay would be approved in every other.
- **An answer follows the passage, not the essay.** `validate_markdown` gets only text and can't say which essay it is. This also means that a passage carried whole into a shorter version stays approved.
- **One answer doesn't undo another.** Rewording or cutting a sentence changes what comes before the next one. If the next one is already answered, its answer is carried over to the new position, because the person made that change themselves.

## Who can answer

Three things must all be true:

1. **The request carries a verified Cloudflare Access sign-in.** The local network is normally let in without one, but not here. On the local network the list can be read, with a link to the signed-in page, and can't be answered.
2. **The sign-in came from a browser, not from an agent's connection.** An agent that connects through Access holds a real token with the owner's email in it. All the tokens seen in this service's probes were of this kind (Claude, GitHub Copilot, OpenCode and the portal), and each has an `oauth` claim. A token with that claim is refused.
3. **The sign-in belongs to the person being asked.** A setting, `PROVENANCE_PEOPLE`, links each sign-in to a credited name.

Answers must also come from this service's own page. The `Origin` header is required here, not just checked when it is present.

**Who is asked** is the first of these that names someone:

1. the mark's `by`;
2. the only person among the contributors;
3. the front matter's `author`;
4. the only person in `PROVENANCE_PEOPLE`.

The last step matters because many essays name only an AI in their record, while the site's byline names a person. If several people remain, any of them can answer, and the record names the one who does.

**What this can't stop:** an agent that controls the person's own browser or computer.

## The page

`/approvals` lists what is waiting, grouped by essay, with a link to each Ghost draft. Each entry shows the sentence, the one before it and the four answers. **Reword** opens the sentence for editing. A second view shows past answers, where one can be changed.

An essay's waiting sentences are replaced each time it is saved, so a sentence the agent has since removed leaves the list. Answers are never removed this way.

## Between the servers

iasp-mcp makes one call over the local network:

```
POST /api/approvals/check
{ "passages": [{ "text": "I suspect so.", "before": "The record is silent.",
                 "voice": null, "by": null, "source": null, "line": 12 }],
  "contributors": ["Claude"], "author": null,
  "draft": { "id": "ghost:abc123", "title": "…", "url": "…" } }
→ { "passages": [{ "state": "waiting", "person": "Jane Editor" }],
    "waiting": 1, "page": "https://…/approvals" }
```

- `state` is `mine`, `notMe`, `reword` (with `wording`), `cut` or `waiting`.
- **Only a call with `draft` adds to the list.** `publish_to_ghost` sends it after the save, once the post has an id. `validate_markdown` leaves it out, so half-finished text never reaches the person.
- **iasp-mcp finds the sentences and sets the markup aside.** This service compares the text. Each rule lives in one place, with shared test cases in `conformance/`.
- **If this service doesn't answer,** iasp-mcp gives today's warning and says that approvals couldn't be checked.
- Concept Clusters needs no change, because `save_essay` already passes iasp-mcp's warnings on.

An agent would see, for example:

> First person: 1 sentence is waiting for Jane Editor to answer at https://…/approvals. Line 12: "I suspect so." If it is your own inference, reword it without "I" and save again.
> Line 20: Jane Editor reworded this. Use: "The silence is hard to explain."

## Storage

| Table | Holds |
|---|---|
| `passages` | The passage, a hash to find it by, and who is asked |
| `passage_drafts` | Which drafts contain it now: the draft's id, title and link, and the line |
| `passage_answers` | Each answer, any new wording, who gave it and when. Rows are only ever added, and the latest one counts |

## Order of work

1. **Check a browser's token.** No probe has recorded one, so confirm that it has no `oauth` claim. If it has, rule 2 needs another test before anything is built.
2. **This service:** the tables, the check, the page and the sign-in rules.
3. **iasp-mcp:** send the sentence before each one, call the check, and report the answers.
4. **Load the existing essays once,** without changing any post, so that there is a real list to answer.
5. **Stop and look.** If the list was quick to answer, this is finished, and the `voice` values can wait.

The tests that matter most are the refusals: no sign-in, an agent's token, another person's sign-in, and a request from another page.

## Left for later

- A line for readers saying that the first-person sentences are the author's own. The answers recorded here would be enough to support it.
- Applying **Reword** and **Cut** without an agent.
- iasp-build, which has no first-person check yet.
- First person in a title or excerpt, and in included files, which iasp-mcp doesn't check yet.

## Decisions needed

1. **Is the exception to the privacy rule acceptable?** *Recommended: yes, limited as above. If not, approvals need another home.*
2. **Add the answer "Not me"?** *Recommended: yes.*
3. **Does a person's own rewording count as approved?** *Recommended: yes. Otherwise they would be asked about words they just wrote.*
4. **Should an answer follow a passage into another essay?** *Recommended: yes, when the sentence before it comes along too.*
