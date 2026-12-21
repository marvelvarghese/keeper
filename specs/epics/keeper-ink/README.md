# Epic: keeper-ink (KI)

**keeper-core KP-11 and KP-12 (#87, #88) gave the whole app the owner's
approved canvas palette ("Memorize, the app in its own colours", 2026-12-17):
ink, the highlighter, Familjen Grotesk, and a sidebar restyled to the
canvas's look, which the owner kept instead of the canvas's icon rail. What
they did not do is lay the screens out: every screen still has its old
geometry, the work is not yet on the canvas's card, a few colours are still
literals, and nothing tests contrast. This epic finishes that: the last of the
palette, the card beside the sidebar, the seven drawn screens built to their
boards, and every screen the canvas did not draw built to the same rules, in
light and dark, on desktop and phones, at WCAG AA. It changes no API: where a
board shows data the API does not serve, the design names the cut.**

When this ships a member opens Memorize on a pale lavender ground with the
sidebar on the left and their work on one white card, sees what is new since
they last looked in one yellow, sees red only for a recording or something
late, and finds every screen laid out as the canvas drew it.

## Status

| Field | Value |
|-------|-------|
| Status | Draft |
| Cluster | **KI** (KI1–KI5) |
| What it is | The detailed plan for the screen layouts that keeper-core's KP-12 note calls "KP-13 to KP-15" (`specs/epics/keeper-core/IMPLEMENTATION-STATUS.md`, "KP-12 as built"). Those keys were never minted: KP-13 is taken by this epic's spec (below), and the layouts themselves are the KI tasks. |
| Spec | Lands as keeper-core task **KP-13** (this doc set, the board snapshots in `design/`, and the new `docs/keeper/ui-brief.md`). |
| Owner(s) | `apps/web-console-next` (everything visible) · `tests/web-console-next` (literals, contrast, "new since you last looked") · `docs/keeper/ui-brief.md` (the binding language) |
| Builds on | keeper-core KP-11 and KP-12 (#87, #88: the palette as the app's tokens, the sidebar restyled), KP-10 (New note, Home), keeper-meetings KG11 (the day, the week, the library, quick find kinds), keeper-offline KN-5/KN-6 (icons, the desktop windows) |
| Changes | Finishes `globals.css` (a few new tokens, four values fixed, a contrast test); the content becomes a card on the ground with the top bar inside it; restyles every screen's layout; moves sign-in off `.mz`; no API, migration or worker change |
| Decisions locked | (1) The canvas is the look; design.md departs from a board only where data, accessibility, the owner's taste or the owner's choices require, and says so. (2) The sidebar stays, page tree included (owner, 2026-12-19); no rail, no pages panel, no phone tab bar. (3) One palette at every merge (#88 already holds it); a screen's layout changes whole, in one PR. (4) Red means recording or late (one exception: the final delete button). |
| Gate | KI2 changes the frame every screen shares; it merges only after a signed-in pass on stage. |
| Shipped as | |

## Read order

1. `design.md` — the tokens, type, components, the sidebar frame and the
   card, every screen (drawn and not), phones, dark mode, accessibility with
   computed contrast, and the migration
2. `design/` — the canvas's boards as reference HTML (they draw the rail; the
   app keeps the sidebar, design.md §6)
3. `implementation-plan.md` — the milestones, tasks and what "done" means
4. `risks-and-open-questions.md` — the owner's calls (KI-A resolved; KI-B to
   KI-F open) and the risks
5. `IMPLEMENTATION-STATUS.md` — what actually shipped
6. [`docs/keeper/ui-brief.md`](../../../docs/keeper/ui-brief.md) — the short,
   binding form of the language, for every UI task in every epic

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KI1 — the palette finished | the bulk shipped in KP-12 (#88); KI-1: the last literals, the new tokens, the contrast fixes, the full-strength ring and the contrast test | no literal colours outside the style files and every pair at AA, tested |
| KI2 — the card | KI-2: the work on a white card beside the sidebar, the top bar inside it, New note in the phone top bar | every workspace screen is on the card on stage |
| KI3 — the drawn screens | Home and New note (KI-3), Find (KI-4), All pages (KI-5), Meetings (KI-6), the meeting page (KI-7), Sign in and the screens before the app (KI-8) | each matches its board in the sidebar frame at 1440px and its phone board at 390px, bound to real data |
| KI4 — the undrawn screens | the page editor (KI-9), Settings (KI-10), trash, dialogs and small surfaces (KI-11), the desktop and phone app windows (KI-12) | no screen has the old geometry |
| KI5 — checked and closed | the accessibility audit (KI-13), the close-out on stage (KI-14) | no open AA failure; every screen checked light and dark at desktop and 375px |
