# keeper-core (KP) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KP0 — the spec | ✅ shipped 2026-12-10 | #3 |
| KP1 — the app, pages and the block editor | ✅ shipped 2026-12-11 (rows 1–14 verified on stage; prod re-check awaits owner sign-in in KR1) | #4 solo off · #5 pages-worker · #6 app frame · #7 edge + SDK · #8 identity internal · #9 workspace basics · #10 tree + editor · #12–#20 keeper-files (KF) |
| KP2 — the MCP server | moved to epic keeper-mcp (KM) | |
| KP3 — live collaboration, history and comments | moved to epic keeper-collab (KC) | |
| KP4 — databases | moved to epic keeper-databases (KD) | |
| KP5 — sharing and search | moved to epic keeper-sharing (KS) | |
| KP6 — import, export and the open-source release | moved to epic keeper-release (KR) | |
| KP7 — write anything | done: KP-10 merged (#84, #85) and checked signed in on stage, 2026-12-18 | |

On 2026-12-10 the owner asked for an epic per milestone. KP2–KP6 keep their
Orunbase milestones here as pointers (milestones are never deleted); their
tasks live in the epics named above, indexed in `specs/epics/README.md`.

## What KP1 shipped

| Task | PR | What landed |
|---|---|---|
| KP-1 | #3 | this doc set |
| KP-2 | #4 | solo mode off; a workspace at first sign-in; members and invitations; free plan 50 members, 3 workspaces |
| KP-3 | #5 | `apps/pages-worker`, migration `200_pages_core`, the merge function, versions, favourites, recents, trash; reviewed independently, 13 findings fixed |
| KP-4 | #7 | pages at the edge (`pages`, `pages_doc` rate families), `client.pages` in the SDK; stage end-to-end 11/11 |
| KP-5 | #6 | the baseline console deleted; the Keeper app frame: sign-in, welcome, Home, sidebar, Settings |
| KP-6 | #9 | rename, members by name, the caller's role, invitation links and `/invite/[token]`; reviewed independently, 2 findings fixed |
| KP-7 | #10 | page tree, page screen, BlockNote editor with autosave, Home recents and favourites, trash, cmd-K by title |
| KP-8 | #8 | identity-worker internal (it answered on workers.dev and trusts edge headers); a test pins every internal worker |
| KP-9 | | this roadmap: one epic per milestone, the handoff in `docs/keeper/` |

## What KP7 is building

KP7 was added on 2026-12-17 at the owner's request ("the app is primarily
notes and knowledge of anyone": the plus should let them type anything, and
the page should be picked for them). It has no section in `design.md`; this
file is its record until one is written.

| Task | PR | What landed |
|---|---|---|
| KP-10 | #84, #85 | New note: the composer (sidebar, Home, cmd-K), saved to the suggested page, a new page or a chosen page; Home as one column |
| KP-11 | #87 | Home and New note in the 2026-12-17 design canvas's ink palette, scoped under `.ink` |
| KP-12 | | The ink palette as the app's own tokens, light and dark; the sidebar restyled, layout kept |
| KP-13 | | Meetings and the meeting page in the canvas's layout: the week, waiting for notes, the floating ink control bar, the transcript |
| KP-14 | | All pages and quick find in the canvas's layout |
| KP-15 | | Log in and sign up, and the phone's tabs, in the canvas's layout |
| KP-16 | #99 | The meeting page's Enhanced / My notes switch, from the blocks the last Enhance run wrote |
| KP-17 | #98 | The screens on the canvas's white card, and Today's status as one line under the brief |
| KP-18 | #100 | Meetings and the meeting page as the canvas measures them: overlapping meetings side by side, the meeting column, the title block, the control bar at the foot and the transcript column |
| KP-19 | #101 | The phone's Home, meeting page and New note at the canvas's phone sizes |
| KP-20 | #102 | A crowded hour on Meetings: at most three lanes, the rest folded into '+N more' |
| KP-21 | #103 | A meeting page's title at the canvas's 28px on a phone |
| KP-22 | #104 | A tab open across a deploy reloads once into the new build instead of 'Something went wrong' |
| KP-23 | #105 | Back on This week after choosing a meeting in another week, the side column shows today's meeting again |
| KP-24 | #107 | The last measured differences: Quick find and New note's place, the pills' colour, the Section select's width, the transcript from the card's top |

### KP-10 as built

- **The suggestion reads titles only.** `suggestPage` proposes the page whose
  title shares words with the note (at least half of the title's telling
  words), over the hundred pages edited most recently. Suggesting a page from
  what the page says, which is what the owner asked for in full, needs the
  server (page text or embeddings) and is a later task; the composer says
  which title words matched, so the member can see why.
- **Adding to a page is a client-side append** through `GET` and `POST
  …/pages/{id}/doc`, not pages-worker's block-append route, which the edge
  does not offer to members. Online, a save that timed out after the server
  applied it and is then retried from the device can add the note twice.
- **Offline, a page must already be on the device** (opened in the last 14
  days or a favourite, KN-4) to be added to; otherwise the composer asks for
  a new page or a retry online.
- **Home dropped three sections**: the day strip (KG-29), today's other
  meetings with Take notes (KG-15) and "Yesterday, in short" (KG-28). Their
  data is still served; the week and the meetings waiting for notes are on
  Meetings. The calendar-connect line that Home showed is now only on
  Meetings and in Settings.
- **Restyled in KP-11.** KP-10 shipped on the app's existing tokens; KP-11
  gives Home and the composer the canvas's ink palette (see below).
- **The page list is asked afresh each time the composer opens** (#85).
  With a 30-second cache, a note written right after saving one as a new page
  was not offered that page; stage caught it after #84 merged.
- **Checked on stage, signed in, 2026-12-18:** a note saved as a new page
  ("Hiring plan"); the next note was suggested that page and added at its end
  under the day's date; a third was added and undone; after a reload the page
  held exactly the first two.

### KP-11 as built

- **Scoped, like the public pages' `.mz`.** `src/styles/ink.css` sets the
  app's own variables again under `.ink` (ink `#1c1b2e`, muted `#5c5a72`,
  field outline `#8e8ca6`, hairline `#eae9f1`, highlighter `#faefa6`,
  Familjen Grotesk), on Home's column and the composer's dialog only. The
  sidebar, page editor and every other screen keep the app's tokens.
- **Dark mode** keeps the same roles: light ink, a dimmed highlighter, and
  `color-scheme: dark` so native checkboxes and radios are not white.
- **Red only where it records or is late:** the brief's "Updated just now"
  dot is the highlighter now, not red.
- **Not yet:** the canvas's icon rail in place of the sidebar, and the other
  canvas screens (Meetings, Pages, Find, Sign-in).

### KP-12 as built

- **The palette is the app's** (`styles/globals.css`): ink, muted ink, the
  3:1 field outline, hairlines, the highlighter and Familjen Grotesk replace
  the Notion-grey tokens and the blue accent everywhere inside the app. Dark
  mode is an ink-tinted near-black (`#181720`) with the same roles. `.ink`
  on Home and the composer now sets nothing; `styles/ink.css` keeps only the
  highlighter and the switch.
- **Links are ink, so they are underlined** (the button's `link` variant).
- **The sidebar keeps its layout** (owner's choice, 2026-12-19: not the
  canvas's icon rail): the canvas's ground (`#f4f4f8`), 34px rows in
  semibold, the current row a white card with a faint edge, New note as an
  ink pill, and the waiting-for-notes count in the highlighter, not red.
- **Not changed here:** the public pages keep `.mz`; screen layouts beyond
  colour are KP-13 to KP-15.

### KP-13 as built

- **Meetings:** the week above a 50px title; Previous, This week and Next
  as quiet fills; Record now as an outlined pill. Waiting-for-notes is a
  tinted card above the week, its heading in the highlighter, each
  recording a white card. Blocks take the canvas's states: soft ink (has
  notes), the highlighter (needs notes), white with an edge (coming up);
  red only while recording. Today's date is a filled violet-ink circle.
  The selected meeting's panel has full-width pills (Open the notepad; Take
  notes and record) and "For this meeting only" with the canvas's switch.
- **The meeting page:** the control bar is the canvas's dark ink bar, moved
  under the notes and sticky at the foot of the page, with Record, Stop and
  Enhance as white buttons. `.ink-bar` in `styles/ink.css` turns the
  variables over inside it. The transcript has the canvas's 18px title,
  bold speakers and 15.5px text.
- **Not built:** the canvas's Enhanced / My notes switch, which needs the
  enhanced notes kept apart from the member's own; a later task.

### KP-14 as built

- **All pages:** the workspace line above a 50px title, New page as an ink
  pill, a 44px filter field, Show as a segmented control (white chip on a
  quiet fill), a 44px Section select. The selection toolbar is the dark ink
  bar with its buttons on `#34324f`. Rows are 52px with semibold titles; a
  selected row takes the sidebar's ground.
- **Quick find:** a 700px dialog with 22px corners, a 21px field, Close
  beside it on every screen, the canvas's filter pills (ink when chosen),
  44px rows with 20px icons, and the key hints underneath (not on phones).
  `ui/command.tsx` changed with it; quick find is its only user.

### KP-15 as built

- **Log in and sign up** leave the landing page's indigo (`.mz`) for the
  app's ink: the form on white with the ink mark, a 44px heading, 52px
  fields and an ink button with 14px corners, a 64px code field; on wide
  screens a lined page (`.ink-paper`) holding a day's brief with its newest
  line in the highlighter. The landing page keeps `.mz`.
- **A phone's tabs** (`app/tab-bar.tsx`, under 768px): Home, Meetings, New
  note as the ink pill, Pages, Find. The drawer keeps the page tree and
  Settings. New note's Save spans the width on a phone. (Replaced on
  2026-12-31 by keeper-phones KZ-2: the side menu and one button.)
- **Departures:** the canvas's account avatar on phone Home is not added
  (Settings stays in the drawer); the sign-in screens keep their own words
  and the code flow, not the canvas's Google and GitHub buttons, which need
  the owner's OAuth setup.

### KP-16 as built

- **No server change.** Enhance already wrote its notes after the member's,
  as top-level blocks it records by id (`PublicEnhanceRun.blockIds`), so the
  switch reads the meeting's newest run that wrote blocks
  (`GET …/enhance-runs`, refetched when the meeting changes) and draws one
  part of the one page: Enhanced is every top-level block from the first of
  the run's blocks still on the page; My notes is every block the run did not
  write. One scoped `<style>` hides the other part
  (`lib/meetings/notes-view.ts`), so both views edit the same document and a
  line added inside the Enhanced section stays in it.
- **The canvas's segmented switch** sits above the notes once there are
  Enhanced notes on the page; it is a tablist (arrow keys, Home, End) and
  spans the width on a phone. The choice is kept per meeting on the device,
  and Enhance turns it back to Enhanced. Under the Enhanced notes, the
  canvas's line "What you typed yourself stays under My notes".
- **Unchanged:** editing the Enhanced blocks still asks before a re-run
  replaces them, and their times still open the transcript (KG-26).

### KP-17 as built

- **The card.** From 768px up the screen beside the sidebar sits on the
  canvas's white card: 10px in from the window on the sidebar's ground, 26px
  corners and a 1px `--card-edge` (`#dedde8`; a white 8% edge in dark).
  `.app-card` in `styles/globals.css`; with the sidebar collapsed the card
  keeps 10px on its left. Phones are unchanged.
- **The top bar floats.** On wide screens `.app-topbar` sits over the card's
  top edge and fills in once the page scrolls, so a screen's content starts
  where the canvas puts it: Home's date at 75px (was 108), Meetings' week
  line at 55px and its title at 79px, as the artboards have them.
- **Today's status is one line under the brief**, as the canvas draws it:
  the highlighter swatch and "Highlighted is new since you last looked."
  when a sentence is marked, then when it was written, then What it read
  (or the changes count) as an underlined link. The heading stands alone.

### KP-18 as built

- **Overlapping meetings sit side by side** (`dayLanes` in
  `lib/meetings-week.ts`): blocks overlap by their drawn height — a block is
  at least 40px of the 520px day, two lines — so two short recordings a
  minute apart share the day's width instead of covering each other.
- **The selected meeting is a full-height column** from 1024px up: 320px on
  the right, `--ink-wash`, a left edge, its contents held 72px down as the
  page scrolls. With nothing chosen it shows the meeting on now, else the
  next one today (`defaultSelection`), else the empty line. Narrower, it is
  the card under the week, as before.
- **The meeting page:** a 42px title with the canvas's line under it
  (`meetingLine`: "Today, 15:30, with Asha, Tomás and Linh", from the
  calendar event, else when it started; the member's own address left out);
  "Saved" or "Saving…" beside the path; the dark bar at the foot of the
  window however short the notes (the column is a flex column and the bar's
  wrapper sticks to the bottom); the transcript a 340px `--ink-wash` column
  under the floating top bar.

### KP-19 as built

- **Phone Home** takes the canvas's phone sizes under 768px: 22px margins,
  Write anything 58px with 18px corners and 18px text, a 17px brief, 19px
  headings. The tab bar leaves the home indicator's inset
  (`env(safe-area-inset-bottom)`) under it.
- **Phone New note:** the canvas's header — Cancel, New note centred,
  Record — and a 52px save button across the width. The touch size that
  grew every button to 40px (KG-18) no longer shrinks it. Pick the page
  for me stays above it.
- **Phone meeting page:** the bar goes back to the page's parent, else to
  Meetings, with "Saved" beside it (KP-18); one full-width tablist under the
  title — My notes and Transcript, with Enhanced first once there are
  Enhanced notes (KP-16's switch steps aside on a phone); the newest live
  line as a card above the control bar; and no tab bar while the meeting
  records (`html[data-recording]`). The transcript still opens as the
  phone's full-screen panel.

### KP-20 as built

- **Found by checking KP-18 on stage:** a burst of six short test
  recordings around 17:00 got six lanes, each 16px wide. `foldLanes` keeps
  a run that needs more than three lanes to two lanes of a third each and
  folds the rest into one "+N more" chip in the third lane; the chip selects
  the first meeting folded away, which the selected-meeting column shows.

### KP-21 as built

- **Found by checking KP-19 on stage:** the phone's meeting title was the
  app's 32px; under 768px a meeting page's title is now the canvas's 28px
  (1.1 line height, -0.02em). Other pages keep 32px; wide screens keep 42px.

### KP-22 as built

- **Found while landing KP-16 to KP-20:** a stage tab opened before a merge
  went from a page to Meetings after the deploy and got `ChunkLoadError` (a
  404 for `/_next/static/chunks/3869-….js`): Meetings' chunk is not in the
  service worker's precache, and the deploy had removed it. `error.tsx` and
  `global-error.tsx` now hand a chunk-load error to
  `src/lib/chunk-recovery.ts`, which reloads the tab once, switching a
  waiting service worker in first (so the reload is not answered from the
  old build's page cache). The reload time is kept in sessionStorage; a
  second chunk failure within a minute shows the error screen instead.

### KP-23 as built

- **Found while reading Meetings for KP-22's stage check:** the chosen
  meeting's key outlived a week change. That only mattered on coming back:
  a meeting chosen in another week, then This week, left the side column on
  "Choose a meeting…" where it would have shown the meeting on now or next
  today. Off This week the column says "Choose a meeting…" either way, as
  the default is today's. `shownSelection` keeps the choice only while it is
  in the week shown, else the week's default.
- **Corrected after the merge (2026-12-21):** the first version of this
  entry and of the contract said the column emptied on any week change; it
  did not. Not shown on stage: the week before had no meetings, and nothing
  was left on the day.
- **As KP-22's second merge:** a tab on the build before #105 went to
  Meetings after #105 deployed and opened the new build with no manual
  reload. Next's own check of the build id did a full navigation there, so
  KP-22's reload was not the path taken.

### KP-24 as built

- **The last measured differences** from 2026-12-21 that no task covered:
  Quick find's dialog starts at 96px and New note's at 64px (were 12dvh and
  10dvh: 120px and 100px at 1000px tall); Quick find's unchosen pills use
  `--ink-soft` (`#474560`, `#c9c7db` in dark); All pages' Section select is
  as wide as the section it shows (`field-sizing: content`, at most 240px;
  it was as wide as the longest page title).
- **The transcript runs from the card's top edge** from 1024px: 340px at
  1089,11 at 1440x1000, the artboard's place, and the floating top bar
  ends at its left edge (`.app-card:has(.app-transcript)`). Phones keep the
  full-screen panel.

## Departures from the design

### Ids and timestamps follow the baseline
The design used integer timestamps and `pg_…` ids. As built: UUID text
primary keys shown as `pg_<32 hex>`, and ISO-8601 text timestamps, because the
baseline's pagination cursors, ids and every other table use them.

### The document is base64 text in D1, capped at 1 MB
The design stored the Yjs state as a blob with an R2 overflow. The baseline's
SQL executor cannot bind a blob, so the state is base64 text; documents over
1 MB are refused (`doc_too_large`) instead of moving to R2, and versions are
stored in D1 with a retention of 100 per page.

### One not-found body
The design had `page_not_found`. As built, a missing page and a page the
caller may not see answer the same `not_found`, as the baseline does.

### Concurrency: a conflict after five lost races
The design said a merge cannot conflict. It cannot lose data, but after
repeated lost optimistic races the route answers 409 `conflict` and the client
resends; sibling positions are unique and retried the same way.

### Markdown conversion is Keeper's own
BlockNote's Markdown and HTML helpers need a DOM and do not run in a Worker
(spiked before the build). The server uses BlockNote only for blocks ↔ Yjs;
Markdown conversion lands as `packages/blocks` in keeper-mcp.

### The editor runs BlockNote 0.57 with Mantine 8.3
Mantine 9 needs React 19.2 and the app is pinned to a React 19 RC. BlockNote
0.57 has no callout block; it arrives as a custom block in keeper-files, and
must be registered in the server editor schema too.

### Sign-in has no passwords
The design spoke of sign-up and password reset. The baseline's identity worker
signs in by email code or OAuth only, so Keeper does the same.

### The MCP endpoint is a path on the edge
Only `api-edge` is public, so `/mcp` is an edge route forwarding to
`mcp-worker`, not a separate host.

### Security fix outside the design
The baseline shipped `identity-worker` with a public workers.dev address while
its API-key routes trust edge-set headers. KP-8 made it internal and added a
test that pins every internal worker; the same fix went to KickKo, Paytrol and
the cirrus baseline itself (sourceplane/cirrus-baseline#38, open).
