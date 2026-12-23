# keeper-chat (KH) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KH1 — ask everything | KH-1 shipped; KH-2 in review; KH-3 not started | #188 |
| KH2 — act when asked | | |
| KH3 — in the meeting, and good enough to trust | | |

## KH-1 — the loop (PR #188, deployed to stage and prod on 2026-12-23)

**The platform probe, on stage, 2026-12-23.** A scripted run (no model) made
real page reads as a throwaway member; each read is a request to pages-worker,
which by its code makes five more (the roles and four policy decisions), so six
Worker invocations a read.

| Run | Reads | Invocations, by that count | Result |
|---|---|---|---|
| 12 steps of 3 reads, four times | 36 | 18 a step, 216 a run | every read 200 |
| control: 1 step of 4, 5, 6, 8, 12 and 16 reads | 4–16 | 24–96 in one alarm | every read 200 |
| control: 12 steps of 16 reads | 192 | 96 a step, 1,152 a run | every read 200 |

So a run of 12 steps fits, with room (KH-B). What the probe did **not** show is
that an alarm starts a fresh count: the documented limit of 32 was never met,
in one alarm or across a run, so nothing here says whether it is reset, counted
another way, or not enforced in a Durable Object's alarm. The design keeps the
cap that would fit it (three calls and five requests to pages-worker a step).

Also seen on stage: text streamed over the socket, a dropped socket resumed the
answer from where it was, Stop kept what was written, a second account got 404
on every route and no socket, and read nothing of the first one's page.

**Not verified:** a real model's answer. `MEETINGS_LLM_API_KEY` is not set on
stage, where a question answers 503 `llm_not_configured`. On prod nobody can
sign in, so only its deploy and health were seen.

## KH-2 — reading

Six tools: `search_pages`, `read_page`, `list_databases`, `query_database`,
`search_meetings`, `read_transcript`. Checked by tests against the real
pages-worker for two members; the stage check follows its deploy.

**The independent review** (2026-12-23) found no way to read, list or count
what a member cannot open. It did find that an outside link could be left in a
stored answer, by an entity, an escape, or a made-up citation whose removal put
the address back together. Answers now go through `withoutLinks`
(`@saas/blocks/unlinked`), which works on what a Markdown parser makes of the
text and repeats until nothing leads anywhere; every trick it listed is a test.
Also fixed from it: a teamspace search that missed its page when many others
matched; a meeting search of only common words that passed the latest meetings
off as matches; dates applied after the latest thousand; a long run outgrowing
its storage; long values, further relations and rows in the trash that were cut
without a word.

**Its second and third rounds** found that text past the parser's limits took
another path, on which a link definition survived; that some texts of an
answer's length took up to 83 seconds to clean; and that taking a link or a
citation out could turn code into words, with a number in it that has no source.
The parser takes time by the square of what it is given, so a long answer is now
cleaned in pieces of about 4,000 characters, cut where a block ends, which the
parser confirms; what it still cannot take is kept as plain words. Of some
30,000 random patterns of up to 64,000 characters the slowest took under 3
seconds. Thousands of lines of nested lists took 5, so those are plain words too.
Random texts (over 160,000 short ones, 5,000 long ones) left no link; one such
search had found that `www.x@host` read as an e-mail address and was linked as a
web address. Also fixed: a row of many long values went past what one call may
give (`properties` now picks which to read whole), and a linked row in the trash
counted as "1 more". A single quote, table or paragraph over 8,000
characters loses its formatting, not its words.

**Its fourth round** found two ways that pieces, each clean, were not clean
together: an empty list item does not end the paragraph it was cut from, and a
footnote defined in one piece changed what was code in another. Footnotes now
define nothing, a cut is made only before an item with something in it, and long
numbered lists and code keep their formatting. The random search that ran before
could not have found either. One that cuts every dozen characters can: over
100,000 texts it found the old code wrong 33 times and the new code never.

**For KH-3 (a gate):** the text of an answer still being written has not been
through `withoutLinks`. The screen must not load or link anything in it.

## Departures from the design

- **A `script` stands in for the model** (KH-1), refused on prod: the probe, and
  how tools are checked on an environment without a key. Its calls run as the
  member who sent it, through the same tools and access checks.
- **Columns the design did not list:** `org_id`, `error` on `kh_messages`.
- **A teamspace scope narrows searches and lists, not reads by id** (KH-2). A
  scope is what the member asked about, not what they may open.
- **"This page" is told to the model, not enforced**: it reads that page first
  and may look further.
- **An e-mail address in an answer stays, as words.** It is often what was
  asked for, and opens no page. No other address does.
- **`search_pages` falls back to any of the words** when nothing the member can
  open has all of them.
- **People's names** come from the workspace's members in the same database, so
  "my tasks" and "who owns it" can be answered without another Worker.
- **pages-worker gained two internal answers** (KH-2): `readable-databases`,
  and a title, kind and version beside `readable-pages`' content. Neither is at
  the edge.
