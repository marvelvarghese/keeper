# keeper-knowledge — implementation plan

Milestones land in order unless the sequencing note says otherwise. Each task
is one pull request, as `docs/keeper/STATE.md` §5 describes, with its contract
in `tasks/`. A milestone is done when its list is true on stage and its parity
rows are verified on prod, recorded in `IMPLEMENTATION-STATUS.md` and the
parity ledger.

## KE1 — people and companies fill themselves

The databases first, by hand; then the filling; then what a row's page shows.

**Done when**
- on stage, a meeting with two outside attendees adds two people and one
  company, linked to each other and the meeting
- the same people in the next meeting add nothing new, and a job title typed by
  the member is unchanged
- another member, the workspace's owner included, cannot find those rows by
  search, link or chat

**Tasks**
- KE-1: A member gets private People, Companies and Tasks databases that Keeper
  can find again.
- KE-2: Attendees of a member's meetings become people and companies.
- KE-3: A person's or company's page shows their meetings and the notes that
  mention them.

## KE2 — tasks in one place

KE-5 changes where to-dos live; it lands only after KE-4 has been in use.

**Done when**
- an action item becomes a row with owner, due date and a link to the moment it
  was said
- every open to-do is in Tasks after the move, once, and Home shows one list

**Tasks**
- KE-4: Action items from notes become rows in a tasks database.
- KE-5: The to-do list becomes the Tasks database.

## KE3 — used and shared

KE-7 crosses access boundaries and gets an independent review.

**Done when**
- ten minutes before a call, a brief shows who is coming, the last meeting and
  what is open
- two members share the same person to a teamspace and end with one row, with
  neither's private notes in it

**Tasks**
- KE-6: A brief before a meeting, from the member's own notes.
- KE-7: A member shares a person or company with a teamspace, and duplicates
  merge.
- KE-8: Agents and the chat know who the member is and who they work with.
- KE-9: What was left open with someone comes back before the next meeting.

## Sequencing note

KE-1, KE-2, KE-3 in order. KE-4 needs KE-1 only. KE-5 waits until KE-4 has been
used on prod. KE-7 needs teamspaces (KT-2, landed). KE-8's MCP tools need KE-1.
KE-2, KE-5 and KE-7 move personal data and get an independent review.
