# Epic: keeper-ink (KI)

**The app has two looks. Most of it is the grey Notion-style UI of the old
brief; Home and the New note dialog wear the owner's approved canvas
("Memorize, the app in its own colours", 2026-12-17) under a `.ink` scope
(KP-11). This epic makes the canvas the whole app's look: its ink,
highlighter and Familjen Grotesk become the app's tokens, an icon rail
replaces the sidebar, the seven drawn screens are built to their boards, and
every screen the canvas did not draw follows the same rules, in light and
dark, on desktop and phones, at WCAG AA. It changes no API: where a board
shows data the API does not serve, the design names the cut.**

When this ships a member opens Memorize on a pale lavender ground with their
work on one white card, moves between Home, Meetings, Pages and Find from a
rail (a tab bar on a phone), sees what is new since they last looked in one
yellow, sees red only for a recording or something late, and never meets a
screen in the old grey.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KI** (KI1–KI5) |
| Owner(s) | `apps/web-console-next` (everything visible) · `tests/web-console-next` (tokens, rail, contrast, "new since you last looked") · `docs/keeper/ui-brief.md` (the binding language) |
| Builds on | keeper-core KP7 as built (KP-10 New note and Home, KP-11 the `.ink` palette), keeper-meetings KG11 (the day, the week, the library, quick find kinds), keeper-offline KN-5/KN-6 (icons, the desktop windows) |
| Changes | Replaces every token value in `globals.css`; retires `.ink` and the old brief; deletes the sidebar and the frame's top bar for a rail, a card and a pages panel; restyles every screen; moves sign-in off `.mz`; no API, migration or worker change |
| Decisions locked | (1) The canvas is the look; design.md departs from a board only where data, accessibility or the owner's taste requires, and says so. (2) One palette at every merge: colours flip globally (KI-2) before any screen's geometry changes. (3) The rail replaces the sidebar; the page tree lives in a panel beside Pages and pages. (4) Red means recording or late (one exception: the final delete button). (5) Phones get a bottom tab bar. |
| Gate | KI1 changes every screen's colours at once; KI2 changes navigation for everyone. Both are merged only after a signed-in pass on stage. |
| Spec | Landed by keeper-core task KP-12 (this doc set and the board snapshots in `design/`). |
| Shipped as | |

## Read order

1. `design.md` — the tokens, type, components, the rail, every screen (drawn
   and not), phones, dark mode, accessibility with computed contrast, and the
   migration
2. `design/` — the canvas's boards as reference HTML
3. `implementation-plan.md` — the milestones, tasks and what "done" means
4. `risks-and-open-questions.md` — the owner's open calls (KI-A to KI-E) and
   the risks
5. `IMPLEMENTATION-STATUS.md` — what actually shipped
6. [`docs/keeper/ui-brief.md`](../../../docs/keeper/ui-brief.md) — the short,
   binding form of the language, for every UI task in every epic

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KI1 — one palette | every colour on a token (KI-1), then the canvas's values, type and primitives everywhere and `.ink` gone (KI-2) | every screen on stage is in the canvas's colours and type, light and dark, and a test holds every contrast pair at AA |
| KI2 — the rail | the rail, card, card bar, account menu and phone tab bar (KI-3); the pages panel with the tree, Pinned, switcher and Trash (KI-4) | the sidebar is gone and every capability it held is reachable |
| KI3 — the drawn screens | Home and New note (KI-5), Find (KI-6), All pages (KI-7), Meetings (KI-8), the meeting page (KI-9), Sign in and the screens before the app (KI-10) | each matches its board at 1440px and its phone board at 390px, bound to real data |
| KI4 — the undrawn screens | the page editor (KI-11), Settings (KI-12), trash, dialogs and small surfaces (KI-13), the desktop and phone app windows (KI-14) | no screen has the old geometry |
| KI5 — checked and closed | the accessibility audit (KI-15), the close-out on stage (KI-16) | no open AA failure; every screen checked light and dark at desktop and 375px |
