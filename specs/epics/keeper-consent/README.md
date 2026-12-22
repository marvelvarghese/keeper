# Epic: keeper-consent (KW)

**People in a meeting can know it is being recorded and stop it, and a
workspace can say what must not be recorded.**

Keeper joins no call, so nobody in the meeting can see it. Today the member
gets one notice about consent and the rest is up to them (KG-A). That is enough
to try Keeper and not enough for a company to allow it.

For members who want to record without awkwardness, and admins who have to
answer for it.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KW** (KW1–KW3) |
| Builds on | keeper-meetings (KG): sessions, chunks, the calendar event · keeper-teams KT-5: workspace settings and the audit log · keeper-sharing KS-9: signed-out pages |
| Changes | A public route on the edge, two tables, checks on every path that takes audio |
| Decisions locked | (1) Rules are enforced by the server when a session starts and on every chunk, not only in the app. (2) Stopping by a participant is final for that recording; the member cannot resume it. (3) Hidden values are removed before the transcript is stored or sent to a model, and cannot be brought back. (4) Keeper claims no legal compliance; the text says what it does. (5) No camera watermark, and no writing links into calendars. |
| Gate | KW2 needs KT-5. KW-2 opens a public route and gets an independent review. |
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
| KW1 — everyone knows | The notice, the participant page | someone without an account sees who is recording and stops it |
| KW2 — a workspace's rules | Allow, warn or block; retention and AI settings | an admin decides once, and the server holds everyone to it |
| KW3 — less to leak | Hiding numbers, a notice in the call | a card number read aloud is not in the transcript |
