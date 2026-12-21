# keeper-ink — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KI-<n>-<slug>` branch with the `Orun-Task: KI-<n>` trailer, following
`docs/keeper/STATE.md` §5, and is between roughly 300 and 1500 changed lines.
A milestone is ✅ when its "done when" list is true on stage, signed in, and
recorded in `IMPLEMENTATION-STATUS.md`.

Every UI task in this epic:

- builds to [`design.md`](design.md) and, for drawn screens, its board in
  [`design/`](design/);
- keeps one palette and one type family on every screen at merge (design.md
  §12): no `.ink`-style scope, no screen half in the old geometry and half in
  the new;
- puts any rule it adds in a plain `.ts` module and tests it in
  `tests/web-console-next` (the suite has no DOM);
- checks the screen it touched on stage in light and dark at 1440px and
  375px before asking for merge, and says so in the PR with what it saw;
- updates `docs/keeper/STATE.md` §3 in the same PR when a fact there changes
  (the frame, the routes, the token file).

The spec itself (this doc set, the board snapshots, the new
`docs/keeper/ui-brief.md`) landed as keeper-core task KP-12, so this epic has
no spec task.

## KI1 — one palette

Colours and type change for every screen at once, before any layout moves.
KI-1 is invisible on purpose: it makes KI-2 a change of values in one file.

**Done when**
- no colour literal remains in `apps/web-console-next/src` outside `src/styles/` and an allow-list, and a test enforces it
- on stage, every screen (Home, Meetings, All pages, a page, a meeting, Settings, sign-in's app screens) is in the canvas's colours and Familjen Grotesk, light and dark
- `.ink` is gone from the code; `ink.css` holds unscoped helpers only
- a test computes every pair in design.md §11.1 from `globals.css` and each meets its threshold
- the favicon, PWA icons and `theme-color` use the new values; the deploy smoke still passes

**Tasks**
- KI-1: tokenise: every hard-coded colour (editor CSS, the page editor, covers, page screen, global error, KP-11's `--ink-*` names) onto a token with today's value; a test for literals
- KI-2: the flip: the canvas tokens become the app's (design.md §2), Familjen Grotesk globally, the `components/ui` primitives to §3, `.ink` retired, the contrast test, icons and `theme-color`

## KI2 — the rail

The navigation changes for everyone, in two steps that each leave every
capability reachable.

**Done when**
- the 240px sidebar and the 44px frame top bar are deleted; the rail and the card frame every `/w/<ws>` screen at ≥720px
- under 720px the tab bar (Home, Meetings, New note, Pages, Find) replaces the drawer
- the account menu offers workspaces, Create workspace, Settings, Invite members (admins), Install app (where possible), Log out
- the pages panel shows on All pages and on pages with the switcher, All pages, Pinned, the tree and Trash; drag to reorder and nest still works with a real pointer
- every row of design.md §6.5 was tried on stage and works

**Tasks**
- KI-3: the frame: the rail, the ground and card, the card's top bar with the save state, the account menu, the phone tab bar, `lib/nav.ts` as the rail's data
- KI-4: the pages panel: the tree, Pinned (renamed from Favorites in the UI), the switcher and Trash beside Pages and pages; the panel as an overlay at 720–1100px and a sheet on phones

## KI3 — the drawn screens

Each task takes one screen (two for KI-5 and KI-10, which share a shell) to
its board and phone board, with the data bindings and cuts of design.md §7.

**Done when**
- Home, New note, Find, All pages, Meetings, the meeting page and Sign in match their boards at 1440px and the phone boards at 390px on stage
- Home highlights the brief's sentences that are new since the member last looked, across reloads, and the legend says so
- the meeting page records with the pill at the bottom, the transcript beside it, and Enhance from the pill
- nothing on any screen is sample text; every cut in design.md §7 is absent, not faked

**Tasks**
- KI-5: Home and New note finished (design.md §7.1, §7.2): "new since you last looked", the next meeting's attendees, recent pages with meeting status, the phone layouts
- KI-6: Find (§7.3)
- KI-7: All pages (§7.4)
- KI-8: Meetings, the week (§7.5), with a phone layout
- KI-9: the meeting page (§7.6): the card bar, the recording pill, the transcript aside, the phone recording screen
- KI-10: Sign in and the screens before the app (§7.7, §8.4): one shell for login, signup, welcome, create workspace, invitation and the OAuth callback; `.mz` leaves the auth screens

## KI4 — the undrawn screens

**Done when**
- the page editor, Settings, trash, the dialogs, toasts, prompts and the error pages follow design.md §8 on stage, light and dark
- the desktop app's quick note and call prompt and the phone app's chrome follow §8.7–§8.8
- no class in `src` still names the old geometry (`h-[30px]` sidebar rows, `w-60` sidebar, 4px row radius)

**Tasks**
- KI-11: the page editor (§8.1): the column, type, BlockNote's menus and Mantine theme, links, code, callouts, covers, banners
- KI-12: Settings (§8.2): the dialog, its nav, every section's rows, Members, templates, agents, calendar, device transcription, unsynced changes, the delete rule (§5.1)
- KI-13: trash, dialogs and small surfaces (§8.3, §8.5, §8.6): the trash popover, confirm, consent, calendar and update prompts, install sheet, toasts, tooltips, menus, not-found and error pages
- KI-14: the desktop and phone app windows (§8.7, §8.8): the quick note window, the call prompt, the connected screens, the MCP connect screen, title-bar colour, safe areas with the tab bar

## KI5 — checked and closed

**Done when**
- an audit of every screen in light and dark at 1440px and 375px (axe plus manual keyboard, screen reader and 400% zoom passes) is recorded with no open AA failure
- every screen was checked signed in on stage in light and dark at desktop and 375px and recorded in `IMPLEMENTATION-STATUS.md`
- `docs/keeper/ui-brief.md` no longer mentions the old tokens; `STATE.md` describes the frame and tokens as built; this epic reads shipped

**Tasks**
- KI-15: the accessibility audit and its fixes
- KI-16: close-out: the stage pass, the status record, the brief and STATE.md

## Sequencing note

KI-1 → KI-2 → KI-3 → KI-4 are strictly in order: each changes what every
screen shares. KI-5 to KI-14 depend on KI-4 and not on each other, except that
KI-9 (the meeting page) and KI-11 (the editor) both touch
`components/pages/page-screen.tsx`: land KI-9 first and rebase KI-11 on it.
KI-10 can run any time after KI-2. KI-15 needs every screen task; KI-16 is
last.

Other epics: a UI task in another epic that starts while keeper-ink is in
flight builds to `docs/keeper/ui-brief.md` (the new language) if its screen
has already been migrated, and to the screen's current look otherwise; it
never half-converts a screen. Databases (KD), public pages (KS4) and the
collab surfaces (KC) are built to design.md §8.9 by their own epics.
