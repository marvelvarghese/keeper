# keeper-ink (KI) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KI1 — one palette | not started | |
| KI2 — the rail | not started | |
| KI3 — the drawn screens | not started | |
| KI4 — the undrawn screens | not started | |
| KI5 — checked and closed | not started | |

The spec (this doc set, the board snapshots in `design/`, and the new
`docs/keeper/ui-brief.md`) landed as keeper-core task KP-12.

## Where it starts from

KP-11 (PR #87) gave Home's column and the New note dialog the canvas's
palette under `.ink` (`apps/web-console-next/src/styles/ink.css`). Everything
else is in the old grey tokens of `globals.css`; log in and sign up are in
`.mz` (`styles/memorize.css`).

## The stage pass (KI-16)

One row per screen, filled in by KI-16 after checking it signed in on
`https://keeper-web-console-next-stage.cookpool.workers.dev`.

| Screen | Light, 1440 | Dark, 1440 | Light, 375 | Dark, 375 | Date | Notes |
|---|---|---|---|---|---|---|
| Sign in (email, code) | | | | | | |
| Welcome, create workspace, invitation | | | | | | |
| Home | | | | | | |
| New note | | | | | | |
| Find | | | | | | |
| All pages (with the pages panel) | | | | | | |
| A page (editor, cover, icon, menus) | | | | | | |
| Meetings, the week | | | | | | |
| A meeting: recording, ready, enhanced | | | | | | |
| Settings: every section | | | | | | |
| Trash, confirm, consent, toasts | | | | | | |
| Quick note window, call prompt | | | | | | |
| Not found, error | | | | | | |

## Accessibility audit (KI-15)

| Screen | axe (light / dark) | Keyboard | Screen reader | 400% zoom | Open issues |
|---|---|---|---|---|---|

## Departures from the design

None yet.
