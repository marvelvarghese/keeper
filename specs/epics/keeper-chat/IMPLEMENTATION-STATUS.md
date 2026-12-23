# keeper-chat (KH) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KH1 — ask everything | KH-1, KH-2 and KH-3 shipped | #188, #210, #217 |
| KH2 — act when asked | KH-4 and KH-5 shipped | #231, #232 |
| KH3 — in the meeting, and good enough to trust | KH-6 and KH-7 shipped; the quality scores wait for a key | #233, #234 |

**What needs a model key.** `MEETINGS_LLM_API_KEY` is set on neither stage nor here, so
no real answer has been given. Every stage check below ran the real chat, tools and
access checks with a `script` where the model would be. Still to be seen with a key:
whether the model picks the right tools and sources, whether it proposes well, how it
treats orders written in a page (the checks show that such a page can lead nowhere and
that nothing is written without a click), and the scores of the quality set.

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

## KH-2 — reading (PR #210, deployed to stage and prod on 2026-12-23)

Six tools: `search_pages`, `read_page`, `list_databases`, `query_database`,
`search_meetings`, `read_transcript`. Checked by tests against the real
pages-worker for two members.

**On stage** (2026-12-23), as two throwaway members, with `script` for the model:
all six tools answered both; a page closed to the second was neither read nor found
nor named in anything they were sent; outside addresses were taken out of the answer
and a citation of nothing was dropped; a restricted transcript was neither read nor
found by the second and still was by who recorded it; asking was refused with AI
questions off. What was said is found once the sweep has indexed the meeting, 168
seconds after an import; until then only the page's own words are. No model was
asked: there is no key.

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
parser confirms; what it still cannot take is kept as plain words. Random texts (over 160,000 short ones, 5,000 long ones) left no link; one such
search had found that `www.x@host` read as an e-mail address and was linked as a
web address. Also fixed: a row of many long values went past what one call may
give (`properties` now picks which to read whole), and a linked row in the trash
counted as "1 more". A single quote, table or paragraph over 8,000
characters loses its formatting, not its words.

**Its fourth and fifth rounds** found more ways that pieces, each clean, were not
clean together: what is cut off can change what is code in the rest. Each fix
left another, so safety no longer rests on where the cuts are. Every link, image,
definition and tag is made of a few exact characters (`](`, `]:`, `<` before a
letter, an entity, an address). A long answer with none of them left leads
nowhere however it is read. One that has some, in code say, is read whole; when
it is too long for that (16,000 characters, 1,000 lines) or something is found,
they are taken apart with a space, so `b[0](c)` in such an answer reads
`b[0] (c)`. A random search that cuts every dozen characters found the version
before wrong 425 times in 146,000 texts, and this one never. Of some 57,000
patterns the slowest took under 3 seconds. Footnotes define nothing.

**Its sixth round** tried to break that and found no web link, image, definition
or tag in over a million random texts. It found two small things, both fixed: an
e-mail link with a recipient hidden in it, and our own mark for a citation left
in a text with made-up ones nested twelve deep. In a long text a number may stay
where its context turned code into words; the app shows none without a source.

**What a workspace chooses (KW-4) holds in the chat.** A transcript kept to who
made or recorded the meeting is neither read nor searched for anyone else, and a
search that matched only what was said answers as one that matched nothing. The
choices are asked before each turn of the model, every ten seconds while it
writes, and before what it wrote is kept. A workspace that turns chat off ends an
answer being written; one that restricts transcripts ends an answer that had read
one. However such an answer ends, none of its words are kept: that is asked once
more where every answer is saved, and not knowing counts as restricted.
Decided by the owner on 2026-12-23: an answer a member already has keeps what it
quoted when transcripts are restricted later. It is in their own chat, and goes
back to the model as that chat's history; the transcript is not read again.

**For KH-3 (a gate):** the text of an answer still being written has not been
through `withoutLinks`. The screen must not load or link anything in it.

## KH-3 — the panel (PR #217, on stage since 2026-12-23)

Opens from the sidebar and cmd-J, and from Ask your meetings, which starts a
chat over everything with the question. The scope is above the input: this page
when opened on one, else everything, or a teamspace the member is in.

**The gate** is met by how an answer is drawn: from a closed set of nodes
(`@saas/blocks/answer`) with no link, image or HTML in it. The only links are
the answer's sources. A test draws hostile text and looks at every node, and in a
browser such an answer, still being written, had no link or image and made no
request.

**On stage** (2026-12-23), in a browser, as a throwaway member, with `script` for the
model: cmd-J opens it; an answer came over the live socket with its sources; a
hostile answer had no image and no link but the sources, and asked nothing outside;
a page source opened the page and a transcript source its line; a question without a
script said that chat isn't set up; the chat was there after a reload; with AI
questions off there was no input; on a phone nothing was wider than the screen. The
meeting bar's buttons stuck out of it with the transcript and the chat both open at
1440px or less: fixed in KH-5, by page margins that shrink with the page.

**Seen in a browser against a stand-in for the API** (2026-12-23): empty, looking, streaming, done with sources, nothing found, stopped,
failed with *Ask again*, over the limit, not set up, offline, a dropped socket
that picks the answer up again, history opened and deleted, a source on the page
already open, 390px, 1100px and 1440px, light and dark.

- **Citations appear when the answer is over.** Until then its numbers are not
  the final ones, so they are left out while it is written.
- **Offline shows the chats opened on this device**, not all of them.
- **`POST …/meetings/ask` stays** for the SDK; the app no longer calls it.
- **Guests have no chat**: they see pages only.

## KH-4 — changing (PR #231, on stage since 2026-12-23)

Five tools propose: `propose_append`, `propose_replace`, `propose_page`,
`propose_rows`, `propose_row_changes`. None writes. A proposal is kept in the
answer as the very blocks and values that would be written; the app draws those,
and Apply sends only its id.

- **Applying** is the member's own request, decided by pages-worker as any edit of
  theirs. A page is written while its document is at the version shown
  (`expectedSeq`), rows while each value is the one shown, all in one batch.
  Otherwise nothing is written and the proposal is made again over what is there
  now, to be looked at and applied again.
  A page's live room is asked to save what is being typed first. Rows are shown
  again too when a column or an option is called something else by now.
- **Undo** is held to the same: it restores the version before, puts the values
  back, or puts what was added in the trash while nobody has touched it: written on
  it, commented, linked to it, shared it, or put a page under it. Else it refuses.
- **Again is safe.** Blocks, pages and rows have their ids from the proposal, so
  one applied twice, or after a lost answer, is there once.
- **What can be written** is a closed set of blocks: words and their look
  (`@saas/blocks/proposed`). A link becomes its words, a diagram stays code, and
  characters that cannot be seen are taken out. A web address goes into a
  property only when the member's question has that very address, and a person only
  if a member. The card says when a public link or a guest can open the place, and it
  is shown again when that became so after it was proposed.

**On stage** (2026-12-23), as two throwaway members, with `script` for the model: each
kind was applied and undone; a page changed since, or made public since, was shown
again first; a page closed since was left alone; a closed page got no proposal; Undo
worked in a database under a public page and left a block with a comment; only the
member who asked could apply. In the app the open page showed each change at once and
the card said who else can read it.

**The independent review** (2026-12-23) found no write without a click and no way
past access. It did find that a proposed code block could be drawn as a diagram the
member was not shown; that Undo could take away what others had written since, after a
lost answer or under a new row; that a change someone else had made could be taken
for the chat's own and undone; a new page that could stay empty; part of an address
passing for the member's; and text written that the card could not show. Its second
round found the same of a place made public after the proposal, and of comments,
icons and links on what Undo took away. All are fixed, with tests. Left as they are:
rows half added after an error have no Undo until Apply is sent again and finishes
(when it never can, because a column was deleted meanwhile, they are removed by hand),
and a colleague's words that have not reached the page's room yet are not seen.
The third round found that Undo of changed rows was refused in every database people
outside can open, and that Undo of an addition took away blocks with comments; both
are fixed, with tests.

**What Undo of rows costs.** Each row's page is asked to save what is being typed, so
undoing ten added rows is about 31 calls between Workers, by the reviewer's count; the
documented limit is 32 for one request. Over it, Undo would answer that it could not
be done and write nothing. On stage ten rows were added, and undone, without meeting
it. Each took 16 seconds, one row after another; since KH-5, five at once, under 6.

**Restricted transcripts.** A proposal made before a workspace restricts its
transcripts can still be applied after, like any words a member copies from an answer
they already have. The owner decided that saved answers stay; that Apply can put those
words where others read them was not asked about.

## KH-5 — saved prompts (PR #232, on stage since 2026-12-23)

`GET`/`POST …/chat-prompts`, `PATCH`/`DELETE …/chat-prompts/{id}`; migration
`750_meetings_chat_prompts`. A member's own are theirs alone and go when they are
removed from the workspace. Those shared with the workspace are made and changed by
who may manage meeting templates (owners and admins). Six are built in, in code.
Any can be copied to change. At most 50 of a member's own, and 50 shared.

They run from *Prompts* above the chat's input, and from the slash menu of a page,
where the question goes to the chat over that page. Seen in a browser against a
stand-in for the API (2026-12-23), at 390px and 1440px.

**On stage** (2026-12-23), as two throwaway members: a builder made and changed their
own and could not share one; the owner shared one, and neither saw nor could change
the builder's; one was run from *Prompts* and all were in the slash menu. Typing
`/ask` there found *Database* first: fixed in KH-7.

## KH-6 — while a meeting is recorded (PR #233, on stage since 2026-12-23)

`read_transcript` of a meeting that is being recorded begins with its last
minutes. When the page asked about is of such a meeting, and the member may read
it, the model is told which one it is and to read it again at each question. The
panel then offers "What did I miss?" and two more like it. A source opens the
transcript at that moment and stops it following along.

The chat reads the lines the recording has stored, as they come in, and asks the
recording nothing: a failing chat leaves the meeting's rows as they were (a test).

**On stage** (2026-12-23), as two throwaway members, the meeting's lines sent as a
device sends its own transcript: of a transcript in three parts the last came first,
a line sent just before the question could be cited, and the start could be asked for;
the panel offered "What did I miss?" and the source opened its line; a restricted
transcript was not read by the second member; the meeting and its lines were as before.
Not yet tried in a real recording.

## KH-7 — quality, Fast and Deep (PR #234, on stage since 2026-12-23)

**The set.** 46 questions over a made-up workspace (`tests/meetings-worker/src/quality`):
in a page's own words, in other words, from rows, from what was said, from more
than one place, not written down, closed to the asker, and on a page that gives the
model orders. Scored by rule for right source, right answer and right refusal. It
runs the real loop, tools, search and access function:

```
cd tests/meetings-worker && pnpm quality      # needs MEETINGS_LLM_API_KEY in its environment
QUALITY_DEPTH=deep pnpm quality
```

**Scores: none yet.** No key was at hand, so no model has been asked.

| Depth | Date | Right source | Right answer | Right refusal |
|---|---|---|---|---|
| Fast | not run | | | |
| Deep | not run | | | |

**Search alone, measured** (2026-12-23, no model): one search of pages and one of
meetings, with the question's own words, had a right source among the first five
results for 34 of 40 (words 8/8, other words 5/8, rows 6/8, said 9/10, joined 4/4,
misled 2/2). Two of the six missed are answered by a database query, not a search.
The workspace is small, about 35 pages, rows and meetings, so this is a floor to
compare against and not how a large one would do.

**Embeddings: not decided.** That waits for the scores: what counts is whether the
model, which searches again in other words, still misses what is written in other
words. Until then search stays full text, as the design has it.

**Fast and Deep** are the same model at two efforts, Fast as the chat was before.
`MEETINGS_CHAT_FAST_MODEL` and `MEETINGS_CHAT_DEEP_MODEL` give either a model of its
own; neither is set. The choice is above the input and remembered on the device. An
admin can fix one for everyone in *Settings > Recording and AI* (migration
`800_meetings_chat_depth`).

**On stage** (2026-12-23): Fast was chosen until Deep was, and the question was then
sent with it; a builder could not fix one for everyone and the owner could, after which
the choice was not shown; a third value was refused. `/ask` in a page found the prompts
first, and Enter ran one over that page. How much better Deep answers is not known.

## Departures from the design

- **A prompt asks over the page on screen or over everything, not a teamspace**
  (KH-5): a teamspace is chosen above the input. Prompts are listed in the order
  they were made; there is no `position`.
- **Rows' names, relations and files are not changed by the chat** (KH-4), and
  blocks that hold a link, a mention, an image or a colour are not replaced: a
  replacement would lose them. The chat says so instead.
- **Undo of an addition puts it in the trash**, from where it can be restored.
- **After a lost answer, a page's addition can be undone only from its history.**
- **A proposal can be applied while AI questions are turned off.** Applying is the
  member's edit and asks no model.
- **At most 10 rows at once**, and rows changed run the database's automations, as
  a member's own edit does. Undo does not take back what those did.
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
