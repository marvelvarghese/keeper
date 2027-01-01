# Epic: keeper-desktop (KL)

**Keeper on a computer uses the width of the window: one page, and one card
beside it, where another page, Ask, comments, history, a transcript or a row
of a database opens. The rest of the frame is quiet until it is needed.**

The website already has its Ink look on a wide screen (KP-11 to KP-24), as one
card with a narrow column and panels of their own on top. This epic is the
wide-screen companion of keeper-phones.

For people who keep a lot of pages and read one while they write another.

## Status

| Field | Value |
|-------|-------|
| Status | In progress |
| Cluster | **KL** (KL1–KL4) |
| Builds on | keeper-core (KP): the app · keeper-chat (KH): Ask · keeper-collab (KC): comments, history · keeper-databases (KD): rows · keeper-meetings (KG): transcripts · keeper-offline (KN-6): the desktop app · keeper-phones (KZ): the box to write or ask, the headings at the edge |
| Changes | From 768px up only. The chat, the comments, the history, the transcript and the row peek lose their own panels and share the second card. |
| Decisions locked | (1) One page and one card beside it, never a third. (2) Every panel opens in that card. (3) Under 768px nothing changes. (4) One build for Mac, Windows, Linux and browsers. (5) The app keeps its name on screen. |
| Gate | KL4 ships with the next release of the desktop app, which is the owner's. |
| Shipped as | |

## Read order

1. `design.md`: the frame, then each screen
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md`: what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KL1 — two cards | The second card, its width, the menu that steps aside, and everything that opens in it | two pages are read and written side by side, and no panel opens anywhere else |
| KL2 — the menu and Home | The menu's order, Home with the box | every place is one click away |
| KL3 — finding and meetings | Search with the page beside the results, All pages, the week, recording beside notes | a page is recognized before it is opened |
| KL4 — the desktop window | The app's window without a title bar | the cards reach the top of the window on a Mac |
