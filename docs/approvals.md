# Approvals: an optional record that a person stands by a text

*Status, 2026-12-29: an optional feature, designed and not scheduled. It is off by default. Don't build it until someone needs it and asks for it. Nothing here is built.*

Some work needs evidence that a named person approved an exact text. Most work doesn't. This document describes that evidence as a setting a publisher can turn on. It grew out of IASP's [voice and approval proposal](https://github.com/jmajerus/iasp/blob/main/proposals/voice-and-approval.md), which asks who is speaking when an agent-drafted essay says "I".

## The setting

| Setting | What happens | Suits |
|---|---|---|
| **Everyday** (default) | iasp-mcp warns about first-person sentences when an essay is checked or saved. Publishing is the approval. Nothing is recorded | Essays and most other writing |
| **Recorded** | A named, signed-in person approves an exact text, and the history is kept. Nothing is blocked | Work that may be questioned later |
| **Required** | The same, and a final version can't be produced without the approvals the publisher requires | Regulated work |

**Everyday is what runs today.** This document changes nothing about it.

**Why it is off by default.** Every approval is work for a person: signing in, reading, answering, and answering again when the text changes. That is worth it only where someone will need the evidence. Elsewhere it is a chore, and people click through chores without reading, which makes the record worse than none.

### Who sets it

- **The publisher sets it on the server.** No agent tool can change it.
- **A document can ask for a stricter setting, never a looser one.** An agent could delete that request from the document, so anything that must hold belongs in the publisher's setting.
- **It isn't part of IASP.** The same marked-up document means the same thing under every setting.

## What gets approved

The publisher also chooses the unit:

| Unit | What is approved | Example |
|---|---|---|
| **Document** | The whole text at one exact version | A protocol or a policy |
| **Block** | One marked block, such as a claim with its source | A dosage, a legal finding |
| **Sentence** | A sentence that says "I", or any text with a `voice` mark | An essay under a person's byline |

Regulated work will probably need **document** first. The sentence unit has the most detail below only because it was designed first.

**An approval holds for the exact version.** For a document, that means a fingerprint of the source and of each finished output. Any change to the words needs a new approval.

## What an approval says

Each approval records:

- **who** gave it: their credited name and the verified sign-in they used;
- **when;**
- **what** they approved: the exact words, or the fingerprint of the document;
- **what they meant by it:** for example `wrote`, `reviewed`, `approved` or `responsible`. These are different statements, and a publisher may need more than one, from different people.

**It names the person, because that is its purpose.** Without the sign-in there would be a name but no evidence for it.

**It is a third kind of record.** `provenance` says who contributed, a stamp says what an agent did, and an approval says what a person stands by. It is kept here, never in the document, where an agent could write one.

**History is never erased.** An approval can be withdrawn. That changes what counts now, and the earlier record stays.

## Who can answer

Three things must all be true:

1. **The request carries a verified Cloudflare Access sign-in.** The local network is normally let in without one, but not here. A visit from the local network gets only a link to the signed-in page.
2. **The sign-in came from a browser, not from an agent's connection.** An agent that connects through Access holds a real token with the owner's email in it. All the tokens seen in this service's probes were of this kind (Claude, GitHub Copilot, OpenCode and the portal), and each has an `oauth` claim. A token with that claim is refused.
3. **The sign-in belongs to the person being asked.** A setting, `PROVENANCE_PEOPLE`, links each sign-in to a credited name, and both are recorded with the answer.

Answers must also come from this service's own page. The `Origin` header must be present and must match the page's configured address exactly. Other writes here accept a request with no `Origin`.

**Who is asked:** for a document or a block, the publisher's setting names who may approve it. For a sentence, it is the first of these that names someone:

1. the mark's `by`;
2. the people among the contributors;
3. the front matter's `author`;
4. the only person in `PROVENANCE_PEOPLE`.

The last step matters because many essays name only an AI in their record, while the site's byline names a person.

If the step that applies names several people, any of *those* people can answer, and the record names the one who does. If the essay names no person and the setting lists several, nobody can answer yet. The agent is told to have the essay name its author.

**What this can't stop:** an agent that controls the person's own browser or computer.

## What "Required" adds

- **A rule for what is enough.** The publisher's setting lists the approvals a final version needs. Each has a meaning, who may give it, and how many people must: for example, one `reviewed` from either of two editors, and one `responsible` from the author. The setting also says whether one person may give more than one of them.
- **Blocking.** Under the other settings nothing is ever blocked. Here, a final version is refused until every approval on that list has been given for this exact version and none has been withdrawn. The refusal says which are missing. A draft can always be made, and says that it is one.
- **The publishing step has to take part.** iasp-mcp saves drafts to Ghost, and a person publishes them there, so iasp-mcp alone can't stop an unapproved essay from going out. It can refuse a final HTML, PDF or EPUB. A regulated publisher would need a publishing system that asks this service first.
- **It fails closed.** If this service can't be reached, a final version is refused. Everywhere else in this service, a failure only warns.
- **The approvals are printed** in the finished document: name, time and meaning for each.
- **It stays with its document.** It never carries over to another one, even for the same words.

## Regulated fields

As one example, the US rules for electronic records and signatures in FDA-regulated work, [21 CFR Part 11](https://www.law.cornell.edu/cfr/text/21/part-11), ask for these among other things:

| Rule | Here |
|---|---|
| A signed record shows the signer's name, the date and time, and the meaning of the signature, "such as review, approval, responsibility, or authorship" (§ 11.50) | Recorded with each approval, and printed under **Required** |
| A signature can't be "excised, copied, or otherwise transferred to falsify an electronic record" (§ 11.70) | Under **Required** an approval holds for one document at one version |
| Time-stamped audit trails, where changes "shall not obscure previously recorded information" (§ 11.10(e)) | History is only added to |

**This is not a claim of compliance.** The rules cover much more, including validation, access control, training and how long records are kept, and other fields have rules of their own. Someone who knows the field has to say what it needs before any of this is built for it.

## The sentence unit in detail

This part was worked out for essays under a person's byline.

### The answers

| Answer | What it means | What the next agent is told |
|---|---|---|
| **Mine** | I stand by these words | Nothing. The sentence is no longer reported |
| **Reword** | I'd say it like this: … | The new wording, to use as written. The new words count as approved, since the person wrote them. The old ones don't |
| **Cut** | I don't say this | To remove the sentence |
| **Not me** | Someone else is speaking, or this isn't a first-person sentence | Nothing. The sentence is no longer reported |

**Not me** is needed because the check has some false alarms, and without this answer the only way to clear one would be to claim words that aren't yours.

**Reword and Cut stay open until they are done.** The old sentence is still in the draft, so it keeps being reported, and stays on the page as answered but not yet applied, until a save no longer contains it.

Any answer can be changed or withdrawn. That changes which answer counts now. It doesn't erase the earlier ones, because a record of what was approved, and when, has to include what was later taken back.

### What an answer covers

An answer belongs to one person and one **passage**: the sentence, the sentence before it, and any `voice` mark on it (`voice`, `by` and the source). If any of these changes, the passage is new and is asked about again. One person's answer never counts for another, even for the same words.

- **Ignored when comparing:** spacing, the style of quotation marks, footnote references, citations, and the brackets of span markup. Everything else counts, including emphasis.
- **The first sentence of an essay** has none before it, so the one after it is used. Otherwise a bare "I disagree." approved in one essay would be approved in every other. If there is neither, the answer holds only for that draft.
- **Under Recorded, an answer follows the passage into any essay.** `validate_markdown` gets only text and can't say which essay it is. So a passage carried whole into a shorter version stays approved.
- **Under Required, an answer holds for one document only.** It is looked up by the draft's id as well as the passage.
- **One answer doesn't undo another.** Rewording or cutting a sentence changes what comes before the next one. If the next one is already answered, the page shows it beside the change, and its answer also covers the passage as the person left it: after exactly their new wording, or after the sentence that came before the cut one. If the agent writes anything else there, it is asked about again.

### The page

`/approvals` lists what is waiting, grouped by document, with a link to each draft. Each entry shows the sentence, its neighbour and the four answers. A second view shows past answers, where one can be changed.

A draft's waiting sentences are replaced each time it is saved, so a sentence the agent has since removed leaves the list. Answers are never removed this way.

### Between the servers

Under **Recorded** or **Required**, iasp-mcp makes one call over the local network:

```
POST /api/approvals/check
{ "passages": [{ "text": "I suspect so.", "before": "The record is silent.", "after": null,
                 "voice": null, "by": null, "source": null, "line": 12 }],
  "contributors": ["Claude"], "author": null,
  "draft": { "id": "ghost:abc123", "title": "…", "url": "…" } }
→ { "passages": [{ "state": "waiting", "person": "Jane Editor" }],
    "waiting": 1, "page": "https://…/approvals" }
```

- `state` is `mine`, `notMe`, `reword` (with `wording`), `cut`, `waiting`, or `noPerson` when nobody can be asked.
- `after` is sent only when there is no sentence before.
- **Only a call with `draft` adds to the list.** `publish_to_ghost` sends it after the save, once the post has an id. `validate_markdown` leaves it out, so half-finished text never reaches the person. Under **Required**, a call without `draft` can't look an answer up, so it reports those sentences as `waiting`.
- **The call needs no sign-in on the local network,** like this service's other calls between servers. It can put a sentence on the list, but it can never answer one. The page shows a draft's title as plain text, and links only to `https` addresses.
- **iasp-mcp finds the sentences and sets the markup aside.** This service compares the text. Each rule lives in one place, with shared test cases in `conformance/`.
- **If this service doesn't answer** under **Recorded**, iasp-mcp gives today's warning and says that approvals couldn't be checked.
- Concept Clusters needs no change, because `save_essay` already passes iasp-mcp's warnings on.

An agent would see, for example:

> First person: 1 sentence is waiting for Jane Editor to answer at https://…/approvals. Line 12: "I suspect so." If it is your own inference, reword it without "I" and save again.
> Line 20: Jane Editor reworded this. Use: "The silence is hard to explain."

### Storage

| Table | Holds |
|---|---|
| `passages` | The passage, a hash to find it by, and who is asked. Under **Required**, the draft's id is part of the hash |
| `passage_drafts` | Which drafts contain it now: the draft's id, title and link, and the line |
| `passage_answers` | Each answer, any new wording, the person's name, the sign-in they used (its email and Access id), what they meant by it and when. Rows are only ever added, and each person's latest one counts |

## If it is ever built

Start from a real case, not from this document:

1. **Ask what the field needs:** which unit, which meanings, who may approve, and how long the record is kept.
2. **Check a browser's token.** No probe has recorded one, so confirm that it has no `oauth` claim. If it has, the second rule under [Who can answer](#who-can-answer) needs another test.
3. **Build Recorded for that one unit,** and use it on real documents.
4. **Add Required** only when the publishing step can take part.

The tests that matter most are the refusals: no sign-in, an agent's token, another person's sign-in, and a request from another page or with no `Origin`.

Three choices in the sentence unit are settled here on paper only, and are worth another look after real use: the answer **Not me**, counting a person's own rewording as approved, and letting an answer follow a passage into another essay under **Recorded**.
