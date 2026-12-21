# keeper-ink (KI) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KI1 — the palette finished | most of it shipped as keeper-core KP-12 (#88): the palette as the app's tokens, Familjen Grotesk, the sidebar restyled; KI-1 not started | #88 |
| KI2 — the card | not started | |
| KI3 — the drawn screens | not started | |
| KI4 — the undrawn screens | not started | |
| KI5 — checked and closed | not started | |

The spec (this doc set, the board snapshots in `design/`, and the new
`docs/keeper/ui-brief.md`) lands as keeper-core task KP-13.

## Where it starts from

KP-11 (#87) gave Home and New note the canvas's palette under `.ink`; KP-12
(#88) made it the app's own tokens in `styles/globals.css`, light and dark,
loaded Familjen Grotesk once, emptied `.ink`, and restyled the sidebar (the
owner kept it instead of the canvas's icon rail, 2026-12-19). Not done: the
card, the screens' layouts, a few literal colours, the contrast fixes of
design.md §11.2 and a contrast test. Log in and sign up are still in `.mz`.

## The stage pass (KI-14)

One row per screen, filled in by KI-14 after checking it signed in on
`https://keeper-web-console-next-stage.cookpool.workers.dev`.

| Screen | Light, 1440 | Dark, 1440 | Light, 375 | Dark, 375 | Date | Notes |
|---|---|---|---|---|---|---|
| Sign in (email, code) | | | | | | |
| Welcome, create workspace, invitation | | | | | | |
| Home | | | | | | |
| New note | | | | | | |
| Find | | | | | | |
| All pages (with the sidebar and its tree) | | | | | | |
| A page (editor, cover, icon, menus) | | | | | | |
| Meetings, the week | | | | | | |
| A meeting: recording, ready, enhanced | | | | | | |
| Settings: every section | | | | | | |
| Trash, confirm, consent, toasts | | | | | | |
| Quick note window, call prompt | | | | | | |
| Not found, error | | | | | | |

## Accessibility audit (KI-13)

| Screen | axe (light / dark) | Keyboard | Screen reader | 400% zoom | Open issues |
|---|---|---|---|---|---|

## Departures from the design

None yet.
