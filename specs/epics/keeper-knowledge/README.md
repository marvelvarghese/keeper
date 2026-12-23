# Epic: keeper-knowledge (KE)

**People, companies and tasks from meetings land in ordinary databases you own,
linked to their meetings and notes, private until you share them.**

After a meeting Keeper knows who was there and who promised what, and keeps it
where nobody looks: attendees as JSON on the meeting, action items in a to-do
list apart from every other task. Granola answers this with People and
Companies screens. Keeper already has databases whose rows are pages, so it
needs no screens: it needs to fill them well and never get in the member's way.

For anyone who meets the same people twice. When it ships, opening Acme shows
the people, meetings, open tasks and notes about Acme.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KE** (KE1–KE3) |
| Builds on | keeper-databases (KD) and keeper-databases-plus (KA): rows, relations · keeper-sharing (KS) and keeper-teams (KT): restricted pages, teamspaces · keeper-meetings (KG): attendees, action items, Your day · keeper-automation KU-4: rows with derived ids |
| Changes | Three tables in pages-worker and an internal route to fill rows; `kg_todos` is retired into the Tasks database; Your day's briefs grow |
| Decisions locked | (1) People, Companies and Tasks are ordinary databases: rename, add columns, delete, export. Keeper finds its columns by id, not name, and skips any that are gone. (2) They start restricted to their member. Attendee details are shown only to a meeting's creator today, and filling a shared database would publish them. (3) Keeper writes only where a value is empty or is still what Keeper wrote. A value a person typed is never changed. (4) A person is matched by email address, a company by the email's domain; never by name alone. (5) A meeting stays a page where the member put it, and is linked to rows, not copied into a database. |
| Gate | KE1 needs a connected calendar on stage to be verified (KG-G). KE-4 is better with KV-2, which makes owners' names good. |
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
| KE1 — people and companies fill themselves | The databases, filling them, linked meetings and notes | after a call with Acme, Acme and its people exist, linked to the meeting |
| KE2 — tasks in one place | Action items as rows, the to-do list moved | a promise made in a meeting is in the same list as every other task |
| KE3 — used and shared | Briefs, sharing with a team, agents | the member walks in prepared, and a team has one Acme |
