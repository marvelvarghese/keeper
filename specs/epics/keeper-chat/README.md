# Epic: keeper-chat (KH)

**One chat over notes, databases and meetings: it answers with sources, only
from what you can open, and edits only when you ask.**

Keeper answers one question at a time about at most eight meetings (KG-17).
Most of what a member knows is not in meetings but in pages and databases, and
a question is rarely the last one. This epic replaces *Ask your meetings* with
a chat over the whole workspace, as the member sees it. It reverses
keeper-core's "built-in AI: not planned"; bringing your own agent over MCP
stays.

For anyone whose workspace is bigger than their memory. When it ships, "what
did we promise Acme?" has an answer with links.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KH** (KH1–KH3) |
| Builds on | keeper-meetings (KG): the model client, Ask's retrieval, the live socket · keeper-sharing (KS): search and the access function · keeper-databases (KD): the query route · keeper-mcp (KM): writes as restorable versions |
| Changes | A Durable Object class in meetings-worker, three tables, one edge route family; Ask's screen becomes the chat; KG's decision that questions are only about meetings |
| Decisions locked | (1) Every tool call runs as the member with the access they have at that moment; nothing they cannot open reaches the prompt. (2) Reading needs no confirmation; every write is shown first and applied on a click, as one version that Undo restores. (3) The chat has no web access and answers render no outside images or links, so a page cannot make it leak another. (4) Conversations are private to the member. An answer worth sharing is saved as a page. (5) It lives in meetings-worker, where the model client and key already are; no new Worker. |
| Gate | KH-1 is a probe and can stop the design. Everything needs the model key (KG-C). |
| Shipped as | |

## Rules shared by KV, KH, KE, KX, KW and KY

1. Keeper is for notes and data; it works in full with no recording and no AI.
2. AI never changes a member's own words unless asked, and it can be undone.
3. Nothing a member cannot open is read, shown or sent for them.
4. What Keeper makes from a meeting is an ordinary page, block or row:
   editable, shareable, exportable. Transcripts, drafts and chat history are
   the exceptions, and each spec says why.

## Read order

1. `design.md` — the model, the routes, what is out
2. `implementation-plan.md` — the milestones and what "done" means for each
3. `risks-and-open-questions.md` — what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md` — what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KH1 — ask everything | The conversation object, reading tools, the chat screen | a question about a page, a database and a meeting is answered in one thread with links |
| KH2 — act when asked | Edits with undo, saved prompts | "turn this into a table and add the tasks" is previewed, applied and undone |
| KH3 — in the meeting, and good enough to trust | Live questions, a quality set, model choice | answers are measured before each model or prompt change |
