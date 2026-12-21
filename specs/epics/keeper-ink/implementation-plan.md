# keeper-ink — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KI-<n>-<slug>` branch with the `Orun-Task: KI-<n>` trailer, following
`docs/keeper/STATE.md` §5, and is between roughly 300 and 1500 changed lines.
A milestone is ✅ when its "done when" list is true on stage, signed in, and
recorded in `IMPLEMENTATION-STATUS.md`.

Every UI task in this epic:

- builds to [`design.md`](design.md) and, for drawn screens, its board in
  [`design/`](design/), in the sidebar frame (design.md §6: the boards draw a
  rail; the app keeps the sidebar);
- changes a screen's layout whole, in one PR; colours and type are already one
  palette everywhere (#88);
- puts any rule it adds in a plain `.ts` module and tests it in
  `tests/web-console-next` (the suite has no DOM);
- checks the screen it touched on stage in light and dark at 1440px and
  375px before asking for merge, and says so in the PR with what it saw;
- updates `docs/keeper/STATE.md` §3 in the same PR when a fact there changes.

The spec itself (this doc set, the board snapshots, the new
`docs/keeper/ui-brief.md`) lands as keeper-core task KP-13. This epic is the
detailed plan for what keeper-core's KP-12 note calls "KP-13 to KP-15"; those
keys were never minted.

## KI1 — the palette finished

keeper-core KP-12 (#88) did most of this milestone: the canvas palette as the
app's tokens in light and dark, Familjen Grotesk loaded once, 10px corners,
`.ink` emptied, the sidebar restyled. KI-1 does what it left.

**Done when**
- ✅ (#88) every screen on stage is in the canvas's colours and Familjen Grotesk, light and dark, and `.ink` sets nothing
- no colour literal remains in `apps/web-console-next/src` outside `src/styles/` and an allow-list, and a test enforces it
- `--faint` is `#6F6D87`, `--ink-mark-edge` `#9C8B2E`, dark `--destructive-foreground` ink, and the focus ring full strength with a 2px offset
- the new tokens of design.md §2.1 exist; a test computes every pair in §11.1 from `globals.css` and each meets its threshold
- the favicon and PWA icons are ink, `theme-color` follows the ground; the deploy smoke still passes

**Tasks**
- KI-1: the palette finished: the last literals (editor CSS, page editor, page screen, covers, global error, icon, manifest), the new tokens, the §11.2 fixes, the sidebar's current row at 700, the literal and contrast tests

## KI2 — the card

**Done when**
- every `/w/<ws>` screen sits on a white card (radius 26, 1px edge, 10px margins) on the ground beside the sidebar, at 768px and wider
- the frame's top bar is inside the card; pages and meetings have the 56px card bar (breadcrumb, save state, favourite star, More)
- under 768px there is no card, the drawer stays, and the top bar has a New note button
- collapsing the sidebar with `cmd-\` keeps the card's margins and does not flash on reload

**Tasks**
- KI-2: the card frame (design.md §6.2–§6.4)

## KI3 — the drawn screens

Each task takes one screen (two for KI-3 and KI-8, which share a shell) to its
board and phone board in the sidebar frame, with the data bindings and cuts of
design.md §7.

**Done when**
- Home, New note, Find, All pages, Meetings, the meeting page and Sign in match their boards at 1440px and the phone boards at 390px on stage
- Home highlights the brief's sentences that are new since the member last looked, across reloads, and the legend says so
- the meeting page records with the bar at the bottom, the transcript beside it, and Enhance from the bar
- nothing on any screen is sample text; every cut in design.md §7 is absent, not faked

**Tasks**
- KI-3: Home and New note finished (§7.1, §7.2)
- KI-4: Find (§7.3)
- KI-5: All pages (§7.4)
- KI-6: Meetings, the week (§7.5), with a phone layout
- KI-7: the meeting page (§7.6) and the phone recording screen
- KI-8: Sign in and the screens before the app (§7.7, §8.4); `.mz` leaves the auth screens

## KI4 — the undrawn screens

**Done when**
- the page editor, Settings, trash, the dialogs, toasts, prompts and the error pages follow design.md §8 on stage, light and dark
- the desktop app's quick note and call prompt and the phone app's chrome follow §8.7–§8.8
- no screen still has the old geometry (4px rows, the 14px body, the old dialog and menu shapes)

**Tasks**
- KI-9: the page editor (§8.1)
- KI-10: Settings (§8.2), with the delete rule (§5.1)
- KI-11: trash, dialogs and small surfaces (§8.3, §8.5, §8.6)
- KI-12: the desktop and phone app windows (§8.7, §8.8)

## KI5 — checked and closed

**Done when**
- an audit of every screen in light and dark at 1440px and 375px (axe plus manual keyboard, screen reader and 400% zoom passes) is recorded with no open AA failure
- every screen was checked signed in on stage in light and dark at desktop and 375px and recorded in `IMPLEMENTATION-STATUS.md`
- `docs/keeper/ui-brief.md` no longer mentions the migration; `STATE.md` describes the frame and tokens as built; this epic reads shipped

**Tasks**
- KI-13: the accessibility audit and its fixes
- KI-14: close-out: the stage pass, the status record, the brief and STATE.md

## Sequencing note

KI-1 → KI-2 are in order: each changes what every screen shares. KI-3 to
KI-12 depend on KI-2 and not on each other, except that KI-7 (the meeting
page) and KI-9 (the editor) both touch `components/pages/page-screen.tsx`:
land KI-7 first and rebase KI-9 on it. KI-8 can run any time after KI-1.
KI-13 needs every screen task; KI-14 is last.

Other epics: a UI task in another epic that starts while keeper-ink is in
flight builds to `docs/keeper/ui-brief.md` if its screen has already been
laid out, and keeps the screen's current layout otherwise; it never
half-converts a screen. Databases (KD), public pages (KS4) and the collab
surfaces (KC) are built to design.md §8.9 by their own epics.
