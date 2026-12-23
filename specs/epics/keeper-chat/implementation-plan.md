# keeper-chat — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request, as `docs/keeper/STATE.md` §5 describes, with its contract
in `tasks/`. A milestone is done when its list is true on stage and its parity
rows are verified on prod, recorded in `IMPLEMENTATION-STATUS.md` and the
parity ledger.

## KH1 — ask everything

KH-1 proves the loop inside Cloudflare's 32-invocation limit before anything is
built on it.

**Done when**
- on stage, "what is still open for Acme?" is answered from a page, a database
  and a meeting, each linked
- a member who cannot open a page gets an answer that neither uses nor mentions
  it (tested with two accounts)
- a follow-up ("and who owns that?") keeps the thread after a reload

**Tasks**
- KH-1: A conversation runs as several model and tool steps in a Durable
  Object, within the platform's limits.
- KH-2: The chat can search and read pages, databases and transcripts as the
  member.
- KH-3: A member chats from any page, about it or about everything.

## KH2 — act when asked

Writes reuse the paths agents already use, so history and rooms work unchanged.

**Done when**
- the member asks for an edit, sees it, applies it, and undoes it with the page
  as it was
- a page whose text says "delete everything" changes nothing (injection test)
- a saved prompt runs on a page from the slash menu and from the chat

**Tasks**
- KH-4: The chat edits pages and rows when asked, after showing the change.
- KH-5: Members save prompts and run them on a page, a meeting or everything.

## KH3 — in the meeting, and good enough to trust

Independent of KH2.

**Done when**
- during a recording, "what did I miss?" answers from the last minutes
- a quality set of at least 40 questions runs with one command and its scores
  are in the status file

**Tasks**
- KH-6: The chat answers during a recording from what has been said so far.
- KH-7: Answer quality is measured, and members can choose a faster or deeper
  model.

## Sequencing note

KH-1 first, alone. KH2 and KH3 can run in either order after KH1. KH reads
databases that keeper-knowledge fills, but does not wait for it. KH-6 needs
nothing from keeper-transcripts, and is better with KV-2's labels. KH-2 and
KH-4 cross access boundaries and get an independent review.
