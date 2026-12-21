# keeper-ink — design

The canvas "Keeper app modernization", subtitled "Memorize, the app in its own
colours", was approved by the owner on 2026-12-17 (Claude Design artifact
`ab6f3e44-6854-462f-85e5-f9bfa7257d41`; it opens only for the owner). Its ten
boards are copied, verbatim, into [`design/`](design/) so that anyone can open
them; [`design/README.md`](design/README.md) lists them. This document turns
them into a specification. Where a board and this document disagree, this
document wins, and says why at the place it departs.

Every decision below names the alternative it rejected. Values are exact: they
come from the boards' CSS and from `apps/web-console-next/src/styles/ink.css`
(KP-11). Paths are relative to `apps/web-console-next/src` unless they start
with a top-level directory.

## 0. Where the app stands (as built, 2026-12-21)

- **Two looks, one app.** `styles/globals.css` holds the grey Notion-style
  tokens of the old [`ui-brief.md`](../../../docs/keeper/ui-brief.md) (text
  `#37352F`, sidebar `#F7F7F5`, accent `#2F6FEB`, the system font, 6px
  radius). KP-11 (PR #87) set the canvas's values again under `.ink`
  (`styles/ink.css`) on two places only: Home's column
  (`components/home/home-view.tsx`) and the New note dialog
  (`components/capture/capture-dialog.tsx`). Familjen Grotesk is imported by
  those two components and by `components/marketing/brand.tsx`.
- **A third scope, `.mz`** (`styles/memorize.css`), dresses the public face:
  the landing page at `/` (`components/marketing/landing.tsx`) and log in /
  sign up (`components/auth/auth-shell.tsx`), in a lilac and electric-indigo
  palette (`#4B3BF5`) that the canvas does not use.
- **The frame** (`components/app/app-frame.tsx`): a 240px sidebar
  (`components/app/sidebar.tsx`, rows from `lib/nav.ts`: New note, Search,
  Home, New meeting, Meetings; then `components/pages/sidebar-pages.tsx`:
  Favorites, Pages tree, Trash; then Settings, Invite members), collapsible
  with `cmd-\` and a drawer under 768px (`components/ui/sheet.tsx`); a 44px
  top bar (`components/app/topbar.tsx`) with portal slots for a screen's
  breadcrumb and actions and the sync indicator; the workspace switcher
  (`components/app/workspace-switcher.tsx`: workspaces, Create workspace,
  Settings, Install app, Log out); quick find (`components/app/search-dialog.tsx`);
  New note; Settings as a large dialog (`components/settings/settings-dialog.tsx`,
  `?settings=account|meetings|workspace|members|agents`).
- **Screens** under `/w/[workspace]`: `home` (`components/home/*`), `meetings`
  (`components/meetings/meetings-screen.tsx`), `pages`
  (`components/library/library-screen.tsx`), `p/[pageId]`
  (`components/pages/page-screen.tsx` with the BlockNote editor in
  `components/editor/*` and, on a meeting's page, `components/meetings/meeting-panel.tsx`).
  Outside the frame: `login`, `signup`, `welcome`, `create-workspace`,
  `invite/[token]`, `auth/callback`, `connect`, `quick-note` (the desktop
  app's quick note window), `desktop/call` (its "call started" prompt),
  `calendar/connected`, `integrations/github/connected`, `not-found`, `error`.
- **Not built yet, so not restyled here:** databases (keeper-databases),
  publish to web and public pages (keeper-sharing KS4), comments, history and
  the inbox (keeper-collab). §8.9 gives the rules those epics build to.
- **Tests** (`tests/web-console-next`, jest, no DOM): logic in plain `.ts`
  modules is what can be tested, so every task below puts its rules (which
  rows the rail shows, what is "new since you last looked", the token table)
  in such a module.

## 1. What the canvas decided

1. **Ink on paper, not grey on white.** One near-black indigo ink
   (`#1C1B2E`) for text and for the one strong fill (primary buttons, the
   recording bar, toasts). A pale lavender ground (`#F4F4F8`) holds the app;
   the work sits on a white card with a 26px radius.
2. **One highlighter.** `#FAEFA6` marks what is new since you last looked,
   what is suggested, and what still needs notes. Nothing else is yellow.
3. **Red means recording, or late.** `#CD2B31` (dots, the now line, the stop
   square) and `#B4232B` (text). It is not the colour of counts, badges or
   errors (one exception, §5.1).
4. **One accent, used sparingly.** `#3F3B7D` for focus rings, links that sit
   in a line of text, today's date badge, the selected time chips and the
   mark. Buttons are ink, not accent.
5. **Familjen Grotesk** for everything, at 400, 500, 600 and 700.
6. **An icon rail** instead of a sidebar: the mark, a round plus (New note),
   Home, Meetings, Pages, Find, and the account at the bottom. The page tree
   lives beside Pages and pages only.
7. **Rows are one line, 44–52px tall, 12px radius**; screens have one big
   title; secondary lines are data (a time, a place), not explanations.

## 2. Tokens

Token names keep the app's current names where one exists, so the local
`components/ui` primitives and every `text-foreground`/`border-input`/
`bg-primary` class keep working (Tailwind maps them in
`tailwind.config.mjs`); new roles get new names. Solid colours stay RGB
channels where Tailwind applies an alpha to them (`--primary`, `--ring`,
`--background`, `--card`, `--popover`, `--destructive*`, `--toast*`), as
`globals.css` does today.

### 2.1 The set

| Token (CSS variable) | Role | Light | Dark |
|---|---|---|---|
| `--ground` (new; `--sidebar` becomes an alias) | the app's ground: behind the card, the rail, the pages panel | `#F4F4F8` | `#121120` |
| `--background`, `--card` | the card (work surface), phone screens, dialogs | `#FFFFFF` | `#1B1A2B` |
| `--aside` (new) | side panels inside the card: transcript, the selected meeting | `#FAFAFC` | `#1F1E30` |
| `--edge` (new) | the card's 1px outline, the active rail item's ring, secondary button border | `#DEDDE8` | `rgba(255,255,255,0.12)` |
| `--border` | hairlines inside the card: row dividers, dialog sections | `#EAE9F1` | `rgba(255,255,255,0.09)` |
| `--foreground` | ink: text, the primary button fill, pills | `#1C1B2E` | `#E9E8F2` |
| `--ink-2` (new) | quiet links and labels that are actions ("All pages", "Record a meeting instead"), inactive segments | `#474560` | `#C9C7DB` |
| `--muted-foreground` | secondary text: dates, places, counts, column headers | `#5C5A72` | `#A9A7BF` |
| `--faint` | placeholders, empty states | `#6F6D87` (was `#77758F`, §11.2) | `#8F8DA7` |
| `--input` | field outlines, checkbox and radio edges, a switch that is off | `#8E8CA6` | `#6E6C86` |
| `--hover` | a row under the pointer, on the card | `#F6F6FA` | `rgba(255,255,255,0.05)` |
| `--hover-ground` (new) | a rail item under the pointer, on the ground | `#E8E7F0` | `rgba(255,255,255,0.07)` |
| `--selected` | pressed rows, the segmented track, quiet button fill, `kbd` | `#EFEFF5` | `rgba(255,255,255,0.09)` |
| `--primary` / `--primary-foreground` | the primary button and the checked switch, checkbox, radio | `28 27 46` / `255 255 255` | `233 232 242` / `28 27 46` |
| `--pill` (new) / `--pill-foreground` | the recording bar, the selection toolbar, toasts | `#1C1B2E` / `#FFFFFF` | `#2B2A4A` / `#E9E8F2` |
| `--pill-muted` (new) | secondary text inside a pill | `#C9C7DB` | `#C9C7DB` |
| `--pill-2` (new) | a secondary button inside a pill ("Undo") | `#34324F` | `#3A3858` |
| `--ring` (and `--accent-ink`, new) | focus ring, links in running text, today's date badge, time chips, the mark | `63 59 125` (`#3F3B7D`) | `165 160 230` (`#A5A0E6`) |
| `--accent-soft` (new) | time chips' fill, "has notes" in the week, the focused field's halo | `#EDECF5` | `rgba(165,160,230,0.18)` |
| `--mark` | the highlighter | `#FAEFA6` | `rgba(250,239,166,0.24)` |
| `--mark-edge` | the highlighter's legend swatch outline | `#9C8B2E` (was `#C2B24A`, §11.2) | `rgba(250,239,166,0.5)` |
| `--recording` (new) | recording dots, the now line, the stop square | `#CD2B31` | `#FF6369` |
| `--recording-on-pill` (new) | the recording dot inside a pill | `#F0676D` | `#FF6369` |
| `--late` | "Late", "Live", "Now 13:20", "Recording" as text | `#B4232B` | `#FF8A8F` |
| `--late-soft` | the fill behind "Late" | `#FDECEC` | `rgba(255,99,105,0.14)` |
| `--event-ink` (new) | text on a "has notes" block in the week | `#2B2A4A` | `#E9E8F2` |
| `--overlay` | behind a dialog | `rgba(28,27,46,0.38)` | `rgba(0,0,0,0.6)` |
| `--shadow-float` | dialogs | `0 30px 70px -20px rgba(28,27,46,0.5), 0 0 0 1px rgba(28,27,46,0.08)` | `0 30px 70px -20px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.08)` |
| `--shadow-pill` (new) | pills and toasts | `0 14px 34px -10px rgba(28,27,46,0.45)` | `0 14px 34px -10px rgba(0,0,0,0.6)` |
| `--shadow-lift` (new) | the chosen segment | `0 1px 2px rgba(28,27,46,0.18)` | `0 1px 2px rgba(0,0,0,0.5)` |
| `--avatar` (new) | the account circle | `#E6E5EE` | `#302F44` |

Retired, with where their uses go: `--secondary`, `--muted`, `--accent`
(→ `--selected` fills), `--destructive` (→ `--late` text, `--recording`
fills; §5.1), `--ink-mark`, `--ink-mark-edge`, `--ink-late`, `--ink-late-bg`
(the KP-11 names, → `--mark`, `--mark-edge`, `--late`, `--late-soft`). The
names the old brief used for Notion values (`#37352F`, `rgba(55,53,47,…)`,
`#2F6FEB`, `#5B8DEF`, `#191919`, `#202020`, `#252525`) must not appear in
`src` after KI-2; a test greps for them.

**Decision: the dark set is the canvas's roles, not its colours inverted.**
The canvas draws light only. Dark uses a deep indigo ground (`#121120`) and a
card one step lighter (`#1B1A2B`), keeps the ink-as-primary rule (light ink
fill, dark text), and dims the highlighter to 24% so light text stays
readable on it (KP-11's choice). Rejected: keeping the old neutral `#191919`
greys (the indigo ink would sit on a grey that is not the brand's) and
inverting the boards mechanically (a white primary button on near-black
glares, and an inverted highlighter becomes mustard).

**Decision: the pill is not ink in dark mode.** A light-ink recording bar on a
dark card would be the brightest thing on screen during a meeting. It is
`#2B2A4A`, a raised indigo. Rejected: `--foreground` (glare), the card colour
(the bar disappears).

### 2.2 Type

Familjen Grotesk (variable, `@fontsource-variable/familjen-grotesk`, already a
dependency), loaded once in `app/layout.tsx`, `font-display: swap`; fallbacks
`ui-sans-serif, system-ui, sans-serif`. Mono stays `ui-monospace, SFMono-Regular,
Menlo, monospace` (code blocks only). Times and counts use
`font-variant-numeric: tabular-nums`. The root stays 16px (Tailwind's rem
sizes are pixels as named); the body's UI size becomes 15px (was 14px).

| Role | Desktop | Phone (<720px) | Where |
|---|---|---|---|
| Screen title | 50px / 1.04, 700, −0.025em | 34px / 1.1, 700, −0.02em | All pages, Meetings |
| Sign-in heading | 44px / 1.05, 700, −0.025em | 34px | Sign in, Check your email |
| Page title | 42px / 1.08, 700, −0.025em | 28px / 1.12, 700, −0.02em | a page, a meeting |
| Greeting | 34px / 1.1, 700, −0.02em | 28px / 1.1 | Home |
| Panel title | 28px / 1.12, 700, −0.02em | 22px | the selected meeting |
| Heading in a page (h2) | 22px, 700, −0.01em | 20px | editor h2; h1 is 28px, h3 18px |
| Section heading | 20px, 700, −0.01em | 19px | Home's Today, To do today |
| Lead | 19px / 1.55, 400 (500 when highlighted) | 17px / 1.5 | the day brief |
| Writing | 21px / 1.5 | 20px / 1.45 | the composer, the Find field (500) |
| Page body | 17px / 1.6 | 18px / 1.45 | the editor |
| Row title | 16px, 600 (17px for the next meeting) | 16px | rows, results, tree headers |
| UI text | 15px, 400–600 | 15–16px | fields, buttons (700 primary, 600 others), panels |
| Secondary | 14px, 400 | 14px | places, times, counts |
| Small label | 13px, 600 | 13px | column headers, legend, status words, chips |
| Rail label | 12px, 600 | 12px | rail items, tab bar |
| Key | 12px, 600, on `--selected`, 5px radius | hidden on touch | `kbd` |

Weights in use are exactly 400, 500, 600, 700. Rejected: keeping the system
stack for the app and Familjen only for titles (the boards set the whole UI
in it, and two families on one screen is the mixing this epic removes);
Inter (the old brief dropped it, and the canvas never uses it).

### 2.3 Radii, spacing, elevation

- **Radii**, the whole scale: 4 (the highlighter on text), 6 (chips, kbd),
  9 (quiet buttons, segments, week blocks), 12 (rows, fields, secondary
  buttons in bars, the selection toolbar's buttons at 10), 14 (rail items,
  composer options, sign-in fields and buttons), 20 (the write field),
  22 (dialogs and the recording bar), 26 (the card), and full (round
  buttons: the plus, the account, pill buttons whose radius is half their
  height). `--radius` becomes 12px; Tailwind's `rounded-sm/md/lg` map to
  9/12/14.
- **Spacing** steps (px): 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 36,
  44, 64. The card's padding is 64px top, 28px sides, 72px bottom on Home
  (a 700px column centred); 44px 44px 36px 48px on list screens; the editor
  36px 48px 40px in a 760px column. Sections on Home are 44px apart; a
  heading to its content 14px.
- **Elevation:** only things that float have a shadow: dialogs
  (`--shadow-float`), pills and toasts (`--shadow-pill`), the chosen segment
  (`--shadow-lift`). The card has an outline, not a shadow. Menus and
  popovers use `--shadow-float` with a 14px radius.

### 2.4 Focus and motion

- **Focus:** every focusable thing shows `outline: 2px solid rgb(var(--ring));
  outline-offset: 2px` on `:focus-visible` (the boards' rule; today it is 60%
  alpha and 1px offset). Fields instead turn their border `--ring` and add a
  3px `--accent-soft` halo (the sign-in board). Text areas that fill a dialog
  (the composer) show no outline; the dialog's frame is the cue. Rejected: the
  current 60% ring (2.6:1 on the ground, below the 3:1 a focus indicator
  needs).
- **Motion:** switches 120ms; the highlighter fades in and out over 1000ms;
  dialogs fade and scale 150ms; the recording level bars animate 1s
  alternate; nothing on the rail or in rows moves. `prefers-reduced-motion`
  stops all of it (the global rule in `globals.css` stays).

## 3. Components

### 3.1 Buttons

| Kind | Look | Size | Use |
|---|---|---|---|
| Primary | `--primary` fill, `--primary-foreground` text, 700 | 44px tall, radius full, 20px padding (48–52px on sign-in, in the composer and on phones) | the one main action on a screen or dialog |
| Secondary | white (card) fill, 1.5px `--edge` inset ring, 600 | 44–46px, radius full or 12 in a bar | the second action ("Take notes and record") |
| Quiet | no fill; `--muted-foreground`, 600, 14px; hover `--selected` fill and ink text | 36px (44px touch), radius 9 | "Move to tomorrow", "Close", "Load more" uses `--selected` fill |
| In a pill | white fill and ink text (primary), `--pill-2` fill (secondary) | 40–44px, radius 12–14 | Stop, Undo, Open the page |
| Icon | quiet, 40px square (44px touch), radius 9 | | Pin, More, week arrows |

`components/ui/button.tsx` keeps `default`, `secondary`, `quiet`, `link`;
`destructive` becomes the confirm-dialog-only variant (§5.1); a `pill` size is
added. Rejected: an accent-filled primary button (the old brief's; the canvas
reserves the accent for focus and links, and ink buttons are its signature).

### 3.2 Fields

44px tall (52px on sign-in), 12px radius (14 on sign-in), 1.5px `--input`
border on the card, 14px horizontal padding, 15–16px text, placeholder
`--faint`. Focus: border `--ring` plus the halo. Every field has a label: a
visible one on forms (sign-in: 15px 600 above the field), a visually hidden
one where the placeholder is the only text the board shows (the to-do adder,
"Filter by title", "Find a page"). Fields sit on the card or the aside, never
on the ground (`--input` is 2.97:1 on `--ground`, §11.2). Selects match
fields (`components/ui/select.tsx`).

### 3.3 Choices

- **Switch:** 46×28, radius 14, thumb 22px white (dark: `--primary-foreground`)
  inset 3px; off `--input`, on `--primary`. A native checkbox with
  `role="switch"` (KP-11's `.ink-switch`, renamed `.switch`). The Meetings
  board draws an accent switch and the Capture board an ink one: **ink**
  everywhere, so a checked control has one colour.
- **Checkbox:** 26×26 radius 8 on Home's to-dos (a 44px hit area around it on
  phones), 18×18 in tables, 16×16 radius 5 in documents; 1.5px `--input`
  edge; checked = `--primary` fill and a white tick.
- **Radio:** 22px circle, 1.5px `--input`; chosen = a 7px `--primary` border.
  The chosen row of a radio list takes `--ground` fill (the composer).
- **Segmented:** a `--selected` track, radius 12, 4px padding; segments 36px
  (40px on phones), radius 9, 14px 600 `--muted-foreground`; the chosen one
  white with `--shadow-lift` and ink text. Find's kind filter is the
  exception the board draws (chosen = ink fill, white text; others
  `--selected` with `--ink-2`): kept, because it sits in a dialog where a
  white segment on a white dialog would not show.

### 3.4 Rows

One line of title, optionally one line of secondary data; 44px minimum
(48px for recent pages, 52px in tables and phone lists); 12px radius
(10px in the tree, 34px tall); `--hover` on hover; icons 18–20px in
`--muted-foreground`, stroke 2. A row is a link or a button as a whole;
secondary actions on it (Move to tomorrow, the tree's "…") are separate
buttons that appear on hover and are always reachable by keyboard and always
shown on touch.

### 3.5 Status words, not chips

The owner's rule is no decorative chips. The boards show four small labels;
each carries state, so each stays, as a word with the least decoration that
keeps it legible:

| Word | Look | Data |
|---|---|---|
| Late | 13px 700 `--late` on `--late-soft`, radius 7 | a to-do past its day (`lib/todos.ts` `isLate`) |
| Recording, Live | 13–14px 700 `--late`, a 7–8px `--recording` dot | a meeting in state `recording`; the live socket's state |
| Needs notes | 13px 600 ink on `--mark`, radius 6 | a recorded meeting with `notesAt === null` (`lib/meetings-week.ts` `needsNotes`) |
| Suggested | 13px 600 ink on `--mark`, radius 6 | the composer's suggestion |

Rejected: dropping them for colour alone (fails §11.3, colour is not the only
cue) and a badge with a count on the rail's Meetings item (the sidebar's
red `WaitingBadge` today: a decoration in the one colour reserved for
recording; the count lives on the Meetings screen).

### 3.6 Pills and toasts

The recording bar (§7.6), the selection toolbar (§7.4) and every toast
(`components/ui/toast.tsx`) are pills: `--pill` fill, `--pill-foreground`
text, radius 18–22, `--shadow-pill`, 8–10px padding with 20px on the left,
one line of 15px 600 text and at most two buttons. Toasts sit bottom-centre,
36px above the bottom edge (above the tab bar on phones), `role="status"`.

### 3.7 Dialogs, menus, popovers

Dialogs: centred horizontally, 64–96px from the top (they open where the eye
is, not mid-screen), max width 700–720px, radius 22, `--shadow-float`,
overlay `--overlay`. The header is one line: a 15px 600 muted title on the
left, actions and "Close" (a word, 44px tall) on the right; sections are
separated by `--border` hairlines. On phones (<720px) a dialog is a
full-screen sheet with "Cancel" left, the title centred and the action right
(PhoneCapture). Menus and popovers: card fill, radius 14, rows 40px (44px on
touch), 15px, `--shadow-float`. Confirm dialogs (`components/ui/confirm-dialog.tsx`):
title, one sentence of consequence, Cancel (quiet) and the action (primary,
or the delete variant of §5.1).

### 3.8 Empty, loading, error

- **Empty:** one line in `--faint` and at most one button. "Nothing left for
  today"; "No pages in the trash"; "No meetings this week".
- **Loading:** skeletons in `--selected`, shaped like the rows they stand
  for, radius 6; nothing moves when data arrives. No spinners except inside a
  button that is working (`loading` on `Button`).
- **Error:** one line saying what failed and a "Try again" secondary button.
  A failed save in a toast: "Couldn't save. Try again" with the action.

### 3.9 Copy rules

Sentence case; verbs on buttons ("Email me a code", "Open the notepad",
"Write the notes"); no exclamation marks, no emoji in UI copy (page icons are
the user's); numbers as digits; times 24-hour as the reader's locale gives
them; no helper paragraphs, no sub-lines under titles that explain the
screen. A secondary line is allowed when it is data: a date range, a place,
"Updated 2 minutes ago". §7 lists the board lines this rule cuts.

## 4. The mark and the name

The mark is the existing `components/brand/mark.tsx` path (a rounded square
with an M cut out), which is exactly the boards' mark. On the rail it is 34px
in `--accent-ink` (the board's `#3F3B7D`), a link to Home labelled
"Memorize, home". On sign-in it is 30px in ink beside the word "Memorize"
(20px 700). The favicon (`app/icon.svg`) and the PWA icons
(`public/icons/*.png`, from `pnpm -F @saas/web-console-next icons`) change
their fill from `#37352F` to `#3F3B7D` (light) and `#A5A0E6` (dark, favicon
only). The deploy smoke's `<meta name="application-name" content="Memorize">`
is untouched. Rejected: an ink mark on the rail (the board colours it accent:
it is the one accent object always on screen and anchors the palette).

## 5. Colour rules

### 5.1 Red

Red is for something that is recording, and for something late. The one
exception: the final button of a confirm dialog that deletes for good (purge
from trash, delete a workspace, remove a member, discard unsynced changes)
is `--late` text on `--late-soft`, never a red fill. Everywhere else
destructive actions are ordinary quiet or secondary buttons whose words say
what happens ("Move to trash"). Rejected: no red at all for deletion (the
one irreversible moment loses the warning every user expects) and the current
red-filled destructive button (`bg-destructive-strong`: loud, and it spends
the colour the canvas saves for recording).

### 5.2 The highlighter

Three meanings, all "look here": new since you last looked (Home's brief, the
legend on Home), suggested (the composer), needs notes (the week, All pages,
the waiting band on Meetings). Text on it is always ink (muted text on the
dark highlighter measures 3.58:1). It is never the only cue (§11.3).

### 5.3 The accent

Focus rings; links inside a sentence ("Write the notes" on the waiting band,
"Design review, 10 Dec" under "Decided last time"); today's date badge in the
week; Enhance's time chips (`--accent-ink` on `--accent-soft`); the mark.
Hover on a link turns it accent (`a:hover`), the boards' rule.

## 6. The frame

### 6.1 Rail and card (≥720px)

- **Ground:** `--ground` fills the window. The **card** is `--card` with a
  1px `--edge` outline, radius 26, margin 10px (top, right, bottom; the rail
  is on its left), and scrolls inside itself. Everything a screen draws is on
  the card.
- **Rail:** 84px wide, `--ground`, padding 18px 8px, items centred with 6px
  gaps, top to bottom:
  1. the mark (34px, `--accent-ink`), 10px below it;
  2. **New note**: a 44px ink circle with a white 20px plus, `aria-label="New note"`,
     opens the composer; 10px below it;
  3. **Home**, **Meetings**, **Pages**, **Find**: 68px-wide items, 9px
     vertical padding, radius 14, a 22px icon (stroke 1.8) above a 12px 600
     label, `--muted-foreground`; hover `--hover-ground` and ink; the current
     one `--card` fill, ink, a 1px `--edge` ring, label weight 700, and
     `aria-current="page"`. Home → `/w/<ws>/home`; Meetings → `…/meetings`;
     Pages → `…/pages` (current also on `…/p/*`); Find opens quick find
     (it is a button, never current);
  4. a flexible gap;
  5. **the account**: a 40px `--avatar` circle with the member's initials
     (14px 700), `aria-label="<Name>, account and settings"`, opening the
     account menu (§6.4).
- The rail is the `nav aria-label="Workspace"` landmark; the card is `main`.
- `lib/nav.ts` becomes the rail's data (`buildRail(slug, opts)`), tested like
  `buildSidebarNav` is today (`tests/web-console-next/src/nav.test.ts`).

**Decision: a rail, and the sidebar goes.** The owner approved it, and the
app's centre of gravity moved from a tree of pages to Home, meetings and
writing (KP7). Rejected: keeping the sidebar beside the rail (two navigation
columns on every screen, the clutter the canvas removed) and a top bar
navigation (the boards never draw one; it fights the meeting page's own top
bar).

### 6.2 The pages panel

The Pages and Meeting boards show a second column between the rail and the
card: **the pages panel**. 228px, `--ground`, padding 18px 12px 18px 4px:

1. the workspace switcher: a 44px button, a 26px ink square with the
   workspace's initial in white, the name (16px 700), a chevron; it opens the
   workspace menu (workspaces with a tick on the current, Create workspace);
2. **All pages** (a list icon), current on `…/pages`;
3. **Pinned** (13px 600 muted label) and the member's favourites, each row
   with the page's emoji or the document glyph (the board's coloured squares
   are decoration and are cut);
4. **Pages** and the tree (`components/pages/sidebar-pages.tsx`'s tree,
   restyled: rows 34px, radius 10, 15px 500 `--ink-2`, children indented
   22px, a 14px chevron in place of the icon when a page has children, a
   meeting that is recording shows an 8px `--recording` dot, the current
   page `--card` fill and ink with `aria-current`); drag and drop, rename,
   "…" and "+" behave as today;
5. a flexible gap, then **Trash** (muted), opening the existing trash popover
   (`components/pages/trash-popover.tsx`) anchored to it.

It shows on `…/pages` and `…/p/*` only. Home and Meetings have the rail
alone, as their boards do. `cmd-\` hides and shows it (the shortcut that
toggles the sidebar today; the state stays on `<html data-sidebar>` so a
reload does not flash, `lib/sidebar-state.ts`). Between 720px and 1100px it
starts hidden and opens over the card from a "Pages" icon button at the left
of the card's top bar.

**Decision: the tree is kept, beside Pages only.** Rejected: dropping the
tree for All pages alone (the tree is how pages nest, and drag-to-nest has no
other home; parity rows 2–3 need it) and keeping it on every screen (the
Home and Meetings boards deliberately have none). "Favorites" is renamed
**Pinned** in the UI (the boards say Pinned and "Pin this page"); the API and
code keep "favorites". Open question KI-A asks the owner to confirm.

### 6.3 The card's top bar

Screens that need one (a page, a meeting, All pages when the panel is hidden)
draw a 56px bar inside the card: padding 0 20px 0 28px; on the left the
breadcrumb, 14px muted, ancestors separated by " / ", the current page in ink
600, truncating from the left; on the right the save state ("Saved",
"Saving…", "Offline", from `components/app/sync-indicator.tsx`), the Pin
toggle (a star, `aria-pressed`), and "More for this page" (…, the page menu).
The frame's own 44px top bar (`components/app/topbar.tsx`) goes; its portal
slots move into the card bar component. Home and Meetings have no bar.

### 6.4 The account menu

Opened by the account circle (and on phones by the circle in Home's header).
A menu, 280px: the member's name (600) and email (muted) as a header row;
then the workspace list (switch; current ticked) and "Create workspace";
then "Settings" (`cmd-,`), "Invite members" (owners and admins only,
`lib/roles.ts`), "Install app" (only where `lib/install.ts` says the browser
can); then "Log out". This is the old workspace switcher's menu plus Invite,
so nothing the sidebar offered is lost.

### 6.5 Where everything went

| Was in the sidebar | Now |
|---|---|
| Workspace switcher | the pages panel's header; the account menu (everywhere) |
| New note | the rail's plus; phone tab bar's middle button; `cmd-K` command |
| Search | the rail's Find; `cmd-K`; phone tab bar |
| Home, Meetings | the rail; phone tab bar |
| New meeting | the composer's "Record a meeting instead"; Find's "New meeting, and start recording"; Meetings' "Take notes and record"; the phone composer's "Record"; `cmd-K` command |
| Meetings waiting count (red badge) | the Meetings screen's waiting band (the badge is cut, §3.5) |
| Favorites | "Pinned" in the pages panel; Pin in the page bar and in All pages |
| Pages tree | the pages panel (Pages, pages); on phones the Pages tab's tree sheet |
| Trash | the pages panel's foot; All pages' selection toolbar moves pages there |
| Settings | the account menu; `cmd-,` |
| Invite members | the account menu; Settings → Members |
| Install app, Log out, Create workspace | the account menu |
| Collapse (`cmd-\`) | hides the pages panel |

### 6.6 Under 720px: the tab bar

Phones get the phone boards' layout, not the desktop boards' wrapped rail:

- No ground and no card: screens are `--card` edge to edge (the phone
  boards are white).
- A **bottom tab bar**, `nav aria-label="Workspace"`: Home, Meetings,
  **New note** (centre: a 48×32 ink capsule with a white plus above the
  label), Pages, Find; each 56px tall, 12px 600 labels, 24px icons,
  `--muted-foreground`, the current one ink with `aria-current`; a `--border`
  hairline above; padding 6px 10px plus the safe area (`pb-safe`). Hidden
  while a full-screen sheet (the composer, a meeting that records) is open.
- The account circle (44px) sits at the right of each tab's header.
- **Pages** on a phone opens All pages; its header has a "Tree" button that
  opens the pages panel as a sheet from the left (the current drawer,
  `components/ui/sheet.tsx`), with the switcher, Pinned, the tree and Trash.

**Decision: a bottom tab bar on phones.** Rejected: the desktop boards'
`@media(max-width:720px)` rule that wraps the rail into a row at the top (it
is the canvas's fallback so the boards do not break when narrowed; it takes
two rows of the screen's top and puts navigation out of thumb reach, and the
phone boards, drawn on purpose, show the tab bar). The breakpoint is the
boards' 720px, not the app's current 768px, so a 768px tablet gets the rail.

### 6.7 Keyboard

`cmd-K` Find (toggles), `cmd-\` the pages panel, `cmd-,` Settings
(`lib/shortcuts.ts`, unchanged). The rail is a tab stop per item in order;
arrow keys are not needed. `Escape` closes any dialog, menu or sheet and
returns focus to what opened it.

## 7. The drawn screens, board by board

Each section: what exists, what changes, what each element binds to, and what
is cut because the API does not serve it.

### 7.1 Home (`design/home.html`; phone `design/phone-home.html`)

**Exists** (KP-10, KP-11): `components/home/home-screen.tsx` with the write
field, `home-day.tsx` (Today: the brief, "Updated …", changes, the next
meeting), `home-todos.tsx` (to-dos with Late, Move to tomorrow + Undo, add),
`home-pages.tsx` (recent pages), already in the canvas palette under `.ink`.

**Changes and bindings:**

| Element | Binds to | Change |
|---|---|---|
| "Thursday, 17 December" (15px muted), "Good afternoon, Ada" (34px) | `lib/greeting.ts` `formatToday`, `greetingLine` | none |
| Write field "Write anything" + "Memorize finds the page for it" | opens the composer | the right-hand line reads "Memorize finds the page for it" (the board) instead of KP-10's wording; hidden under 720px |
| Today: the brief | `POST …/day` `brief.sentences` | sentence parts that link to pages stay links |
| Highlighted sentences, "Highlighted is new since you last looked" | **partly served.** The server says what the brief is; it does not know what this member has seen. KI-5 adds `lib/seen-brief.ts`: the sentences last shown are kept in `localStorage` per member, workspace and day (`keeper:<usr>:<org>:seen-brief:<YYYY-MM-DD>`, registered for the sign-out wipe, `lib/local-registry.ts`); a sentence not in that set is highlighted until the member has had the screen visible for 5 seconds, then recorded as seen. Today's 2.6s in-tab flash goes. | the legend line (13–14px muted, a 20×11 swatch with `--mark-edge` outline) shows only when something is highlighted; "Updated 2 minutes ago" is `statusLine(writtenAt)` |
| "What changed" toggle | `changes` | kept as a quiet button; the board does not draw it, but it is how a member reads what the highlight summarises |
| Next meeting: "15:30", title, "45 minutes with Asha, Tomás and Linh", "Open the notepad" | `next` from `/day`; duration and names from the calendar event with the same key (`useDayEvents`, `CalendarEvent.attendees`, first names, the member left out, "and N others" past three) | the attendees line is new; without a calendar connection the line is omitted |
| To do today, "2 left" / "Nothing left for today" | `GET …/todos` (KG-27), `lib/todos.ts` | rows 44px, 26px checkbox, source line ("From Design review, 10 Dec") links to the meeting's page |
| Late | `isLate` | as §3.5 |
| Move to tomorrow → "Moved to tomorrow. Undo" | `PATCH …/todos/{id}` `dueDay` | the board shows the Undo inline under the list (`role="status"`), not a toast: adopted, because the toast covers the list on phones |
| Add something for today | `POST …/todos` | 44px field + "Add" (`--selected` fill, 12px radius) |
| Recent pages, "All pages" | `GET …/recents`; `GET …/meetings` (state, `notesAt`) joined by `pageId` | rows 48px with a document or meeting (waveform) glyph; the secondary line is the time ("2 hours ago"); for a meeting with no notes "Recorded yesterday, no notes yet". **Cut:** the board's section name before the time ("Product, 2 hours ago"): recents do not carry the top-level page (the library does, as `root`); adding it is a pages-worker change outside this epic, so the line is the time alone |

**Phone:** the account circle at the right of the header; the write field
58px, radius 18; Today's brief 17px; the next meeting as one bordered row
(time, title, "Open the notepad" as an underlined link); to-dos as 52px rows
with hairlines, the checkbox inside a 44px target; no recent pages (the
phone board omits them; they are a tap away under Pages). The tab bar.

### 7.2 New note (`design/new-note.html`; phone `design/phone-new-note.html`)

**Exists:** `components/capture/capture-dialog.tsx` and `lib/capture.ts`,
already drawn to this board by KP-11 (header, 21px text, Save to with
Suggested, Another page with a page finder, "Pick the page for me" switch,
the save pill, the toast with Undo and Open the page).

**Changes:** the switch's helper line ("You see where a note goes before it
is saved.") is cut (§3.9). "Pick the page for me" is remembered per member in
`localStorage` (today it resets to on at every open; a member who turned it
off meant it). **Suggestion reasons** bind to `suggestPage`, which reads
titles only (KP-10 as built): the line says which title words matched
("It mentions onboarding, like this page's title"). The board's
content-based reason ("It mentions the onboarding checklist, like this page
does") is **cut** until the suggestion reads page text (a server task noted
in keeper-core's KP-10 as built, not part of this epic).

**Phone:** a full-screen sheet: "Cancel" (left, `--ink-2`), "New note"
(centre, 16px 700), "Record" with a red dot (right, starts a new meeting);
the text fills the space (20px); Save to below a hairline; a 52px full-width
primary save button. The switch is not shown on phones (the suggestion is
pre-chosen when there is one, as the board draws).

### 7.3 Find (`design/find.html`)

**Exists:** `components/app/search-dialog.tsx` (cmdk), `search-source.ts`
(title match, client side), `lib/search-kinds.ts` (All, Pages, Meetings),
`lib/commands.ts` (New note, New meeting).

**Changes and bindings:** the dialog per §3.7, 96px from the top, max 700px;
the field 52px, 21px 500, placeholder "Search <workspace name>", a 22px
search glyph, "Close"; the kind filter per §3.3; result rows 44px+ with a
20px kind glyph (`role="img"`, labelled Page or Meeting), the title 16px 600
with the matched part in 700 (`mark` with no fill), and a second line; the
first row is active with an `Enter` key hint; a hairline, then the two
actions: "New page called <query>" (creates the page with that title) and
"New meeting, and start recording" (a red dot); a footer of key hints
(`Up Down` to move, `Enter` to open, `Esc` to close), hidden on touch.

**Data:** the second line is **where** the page is (its parent's title, or
"Top level") for pages, and the day and time for meetings (from the meetings
list). **Cut:** the board's text snippets ("How we run a design review: …")
and "Decided: …" lines: they need full-text search over page content, which
is keeper-sharing KS1 (not built). When KS1 lands, its snippet replaces the
location line; `search-source.ts` is the only file that changes, as its
header already says.

**Phone:** a full-screen sheet; the field at the top; the footer hints
hidden.

### 7.4 All pages (`design/all-pages.html`)

**Exists:** `components/library/library-screen.tsx` and `lib/library.ts`
(KG-23): filter by title, kind chips (All, Pages, Meetings, Created by me),
section select, sortable Title / Last edited, Owner column, selection with
favourite and trash, Load more.

**Changes and bindings:** the title "All pages" at 50px with the primary
"New page" (pill, plus icon) on the right; **cut** the board's sub-line
"Everything you can open in Northwind" (a helper line, §3.9). The controls
row: the 44px filter field (max 320px), the kind filter as a segmented
control, "Section" with a 44px select on the right. The selection toolbar is
a pill (§3.6): "2 pages selected", Pin, Move to trash, Clear (`--pill-muted`
text). The table: 52px rows, 13px 600 muted headers, `--border` hairlines,
selected rows `--ground` fill; columns: checkbox, Title (glyph + title 600 +
a status word: "Recording" when the meeting's `state` is `recording`,
"Needs notes" per `needsNotes`), Section (`PublicLibraryPage.root.title`, or
"Top level"), Created by (`ownerName`: the column was "Owner"; the board's
"Created by" is the truer name for `createdBy`), Last edited (right-aligned,
the sort button). "Load more" is a `--selected` button, centred.

**Phone:** the controls wrap; the table becomes a list of 52px rows (title,
then "Section · time" in muted), with selection by long-press replaced by a
"Select" quiet button in the header; the "Tree" button (§6.6).

### 7.5 Meetings, the week (`design/meetings.html`)

**Exists:** `components/meetings/meetings-screen.tsx`, `lib/meetings-week.ts`
(KG-24): the week grid with statuses, the waiting list, the selected
meeting's panel with Take notes, Take notes and record, the auto-record
switch and the template select.

**Changes and bindings:**

- Header: "14 to 18 December" (16px muted, `weekLabel`), "Meetings" (50px);
  on the right, previous / "This week" / next as `--selected` buttons
  (40px, radius 10).
- The waiting band (`--ground` fill, radius 18): its heading, highlighted,
  "Two recordings are waiting for notes" (`waitingForNotes`, the count in
  words to ten), then one card per meeting (title 15px 600, "Wednesday,
  38 minutes" from `startedAt`/`endedAt`, "Write the notes" in accent) → the
  meeting's page. Omitted when none wait.
- The legend: Has notes / Recorded, needs notes / Coming up, each with its
  swatch.
- The grid: hours 09:00–17:00 (`DAY_START_HOUR` stays 8 → **changes to 9**,
  `DAY_END_HOUR` 18; the board's range), 56px per hour, `--border` hour
  lines, day columns separated by hairlines; today's column `--aside` fill,
  its date in a 28px accent circle; blocks per status: has notes
  (`--accent-soft`, `--event-ink`), needs notes (`--mark`, ink), coming up
  (card fill, **1.5px `--input` ring**, was `#BDBBD3` on the board, §11.2),
  selected (`--event-ink` fill, white text, a 3px card and 5px
  `--event-ink` double ring); each block's second line is its status word
  ("Notes ready", "Needs notes", "Not recorded" when the event's prefs say
  `autoRecord: false`), and the block is a button with `aria-pressed`.
  The now line: 1.5px `--recording` across today, "Now 13:20" in `--late`
  (`nowPct`).
- The panel (`aside`, 320px+, `--aside`, a `--border` left edge): "Thursday,
  15:30 to 16:15", the title (28px), the attendees (from the event), "Open
  the notepad" (primary, full width) and "Take notes and record"
  (secondary, red dot); "For this meeting only": "Record when it starts"
  (switch, `PUT …/meeting-prefs/events/{key}`) and "Notes template"
  (select); "Decided last time" with its bullets and the link to that
  meeting.

**Data:** "Decided last time" is served only for the day's next meeting
(`DayResponse.next.lastTime`). The panel shows it when the selected block is
that meeting and omits it otherwise. **Cut:** "Moved from Thursday" (no API
records a calendar move). When nothing is selected, the panel shows the next
meeting (the board's default), not today's "Choose a meeting" line.

**Phone** (not drawn): the week becomes today's list and a day switcher
(Mon–Fri as a segmented control), one 52px row per meeting (time, title,
status word); the waiting band stays above it; tapping a row opens the panel
as a sheet.

### 7.6 The meeting page, recording (`design/meeting.html`; phone `design/phone-recording.html`)

**Exists:** `components/pages/page-screen.tsx` (title, cover, icon, editor,
breadcrumb, page actions), `components/meetings/meeting-panel.tsx`
(`MeetingBar` under the title: Record/Stop, elapsed time, level meter,
upload status, "Share a tab's audio", template picker, Enhance;
`TranscriptPanel` beside the page with Live / Reconnecting… / Offline;
consent and Screen Recording dialogs), `lib/meetings/*`.

**Changes and bindings:**

- The pages panel on the left (§6.2) with this meeting current.
- The card's top bar (§6.3): breadcrumb, Saved, Pin, More.
- The article: max 760px, 36px 48px padding; title 42px; the meta line
  "Today, 15:30, with Asha, Tomás and Linh" (15px muted) from
  `meeting.calendarEvent` (`startsAt`, `attendees`), else from `startedAt`
  alone ("Today, 15:30"). Body per §2.2.
- **The recording bar moves** from under the title to a pill (§3.6) sticky
  20px above the bottom of the card's main column, centred. Three states:
  - recording: a `--recording-on-pill` dot, "Recording 12:48" (17px 700
    tabular), the level as six 3px bars (`--pill-muted`, animated, still
    under reduced motion), the upload line in `--pill-muted` ("Mic and call,
    all parts saved" from `uploadLine` and the capture sources), and "Stop"
    (white button, a red square);
  - stopped: "Recorded 12:48. The transcript is ready." (or "Transcribing…"
    until it is), "Template" select on `--pill-2`, "Enhance notes" (white);
  - enhanced: "Notes enhanced from the transcript." and "Record more".
  "Share a tab's audio" (Chromium only) and the consent notice stay, as the
  first click of Record asks them, in dialogs per §3.7.
- **The transcript aside** (340px+, `--aside`): "Transcript" (18px 700),
  "Live" (`--late`, dot) while live or "12 min 48 s" after; segments with the
  speaker (14px 700) and time (muted tabular) above 15.5px text; the line
  still being heard in `--muted-foreground`. Enhance's time links
  (`#t=mm:ss`, `lib/meetings/stamps.ts`) render as chips: 13px 600
  `--accent-ink` on `--accent-soft`, radius 6.

**Cut or changed from the board, with reasons:**

- **The Enhanced / My notes tabs** are cut on desktop. The member's notes and
  the "Enhanced notes" section Enhance writes are one Yjs document
  (keeper-meetings §5, KG-4); a tab that hides half of a document would hide
  edits and break the one-editor model. The page shows both, the enhanced
  section after the member's notes, as built. Rejected: two editors over
  two fragments (a schema change to every meeting page).
- **Undo after Enhance** is cut: undoing a run means restoring the page
  version before it, and version history in the app is keeper-collab KC2.
  The bar says "Notes enhanced from the transcript." and offers "Record
  more"; a re-run replaces its own blocks as today.
- The board's footnote ("Each time opens the transcript at that moment…")
  and the transcript's "Following the latest. Scroll up to read back…" are
  cut (§3.9). The follow-the-latest behaviour stays (`isNearBottom`).

**Phone** (`design/phone-recording.html`): a 44px back button, the parent's
title, "Saved", More; the title 28px with the meta line; a segmented "My
notes / Transcript" (with a red dot while live) switching the screen between
the document and the transcript (on a phone they cannot sit side by side;
this is a view switch, not a split of the document); under My notes, a
"Live" card showing the newest transcript line, which opens the transcript;
the pill at the bottom: the time (20px), the level, "Recording. All parts
saved", and a 52px "Stop". The tab bar is hidden while recording.

### 7.7 Sign in (`design/sign-in.html`)

**Exists:** `components/auth/login-screen.tsx` in `AuthShell` (`.mz`), at
`/login` and, with other words, `/signup`; OAuth buttons for configured
providers; the code step with "Dev code" on stage; "Use a different email".

**Changes and bindings:** the `.mz-auth` shell is replaced by the board's
split: a left column (padding 40px 32px 48px) with the lock-up top-left (the
30px mark and "Memorize"), a centred 400px column, and at the foot one line
"New here? Signing in with a new email makes your account."; the right
column (≥ 900px wide windows only) is the paper: `--ground` with ruled lines
every 40px (`rgba(28,27,46,0.07)`) and a margin line at 72px, a date line,
and a 30px/40px paragraph in the voice of Home's brief with one highlighted
sentence, then one 16px muted line. Steps:

- email: "Sign in" (44px), the sub-line "Enter your email and we'll send a
  six-digit code. No password to remember." (kept: it is the only place the
  app explains that there is no password, and the owner approved it on the
  board; KI-B asks), the labelled Email field, "Email me a code" (primary,
  52px, radius 14), "or" divider, "Continue with Google" / "Continue with
  GitHub" (secondary, only the providers the API reports);
- code: "Check your email", "We sent a six-digit code to <email>. It works
  for 10 minutes." (the minutes from `LoginStartResponse.expiresAt`), the
  64px code field (30px 600, 0.4em tracking, centred, `one-time-code`),
  "Sign in", then "Send a new code" and "Use a different email" as accent
  underlined text buttons; "Dev code: …" stays on stage under the field.

**Decisions:** `/signup` keeps working but shows the same screen (the board's
foot line says one screen serves both, and the API already makes an account
on a first code). The **margin line is accent at 20%**, not the board's red:
red is reserved (§5.1), and the line is decoration. The right column's text
is fixed copy, not the member's data (there is no member yet). Rejected:
keeping `.mz` for sign-in (a third palette on the way into the app).

## 8. The screens the canvas does not draw

All follow §2–§6. What each becomes:

1. **The page editor** (`components/pages/page-screen.tsx`,
   `components/editor/editor.css`, `page-editor.tsx`, `schema.tsx`): the card's
   top bar (§6.3); the column as §7.6; the title 42px; body 17px/1.6;
   headings h1 28 / h2 22 / h3 18, 700; links `--accent-ink` underlined at 3px
   offset; inline code on `--selected` radius 4; code blocks on `--ground`,
   radius 12, the existing light/dark code themes re-tinted to the ink
   palette; callouts `--ground` fill radius 14 (their colour options map to
   the palette); to-do blocks the 16px checkbox; quotes a 3px `--input` bar;
   the BlockNote side menu, slash menu, formatting toolbar and link popover
   as menus (§3.7), Mantine's theme variables set from the tokens; the text
   selection `--mark`; covers keep their six presets re-tinted in the
   palette (`lib/covers.ts`: sand, sky, sage, rose, slate, dusk become the
   ground, accent-soft, mark and three ink tints); the icon and cover pickers
   as popovers; the trashed and schema banners as one line on `--ground`
   with one button.
2. **Settings** (`components/settings/*`): the dialog per §3.7 at the size it
   has (min(1150px, 100vw−100px) × 80vh, full screen on phones), radius 22;
   its left nav on `--ground` with rail-like rows (44px, radius 12, current
   = card fill + edge ring + 700); each section a 28px title and groups of
   one-line rows (label left, control right) separated by hairlines; switches
   and selects per §3; Members as a table like All pages; Meeting templates,
   Agents (connections with Revoke), Calendar, device transcription,
   Unsynced changes in the same row language; destructive actions per §5.1.
3. **Trash** (`components/pages/trash-popover.tsx`): a popover from the
   pages panel (420px, max 70vh): a filter field, rows (glyph, title, "N days
   left" muted, `--late` under 7 days), Restore (quiet) and Delete for good
   (opens a confirm, §5.1); "No pages in the trash" when empty.
4. **Welcome, create workspace, invitation**
   (`components/auth/welcome-screen.tsx`, `create-workspace-screen.tsx`,
   `invite-screen.tsx`, `centered.tsx`, `connect-calendar-step.tsx`): the
   sign-in shell's left column alone, centred (no paper column): the
   lock-up, a 44px heading, at most one field, a primary button and a quiet
   "Skip"; the invite shows "Join <workspace>" and who invited.
5. **Errors and not found** (`app/not-found.tsx`, `app/error.tsx`,
   `app/global-error.tsx`): the same centred column, one sentence, one
   button home.
6. **Dialogs and small surfaces:** the consent and Screen Recording dialogs,
   the confirm dialog, the calendar prompt (`components/meetings/calendar-prompt.tsx`),
   the update prompt (`components/app/update-prompt.tsx`, a pill: "A new
   version of Memorize is ready" + Reload), the install sheet, the launch
   action, toasts, tooltips (ink pill, 13px, radius 9), the sync indicator
   (text in the card bar: "Saved", "Saving…", "Offline", "N not synced"
   linking to Settings).
7. **The desktop app's windows** (`apps/desktop` loads the hosted app): the
   quick note window (`app/quick-note`, `components/quick-note/quick-note-screen.tsx`)
   is the composer without the dialog chrome, as the phone composer is laid
   out; the "call started" prompt (`app/desktop/call`,
   `components/meetings/call-prompt-screen.tsx`) is a small card on
   `--ground` with the call's name, "Take notes" (primary) and "Not now"; the
   native title bar takes `theme-color` from `--ground` (light `#F4F4F8`,
   dark `#121120`; `lib/web-manifest.ts` `THEME_COLOR_*`).
8. **The phone app** (KG-13, the same hosted app in Tauri): the §6.6 layout;
   the tab bar pads by the safe area; the recording pill stays above the
   home indicator.
9. **For epics not built yet:** databases (keeper-databases) use the All
   pages table (§7.4) for the table view, week-grid blocks (§7.5) for the
   calendar view, 14px-radius cards on `--ground` for the board view, and the
   page column for the row page; public pages (keeper-sharing KS4) use the
   page column on a white page with the lock-up at the top and no rail;
   comments and the inbox (keeper-collab) use rows and the aside. Those
   epics own those screens; this section is the rule they build to, and each
   of their design docs should point here.
10. **The landing page** (`/`, `.mz`): out of scope; KI-C asks the owner
   whether it moves to the ink palette too.

## 9. Phone layouts in one place

Under 720px: the tab bar (§6.6); no card; 22px side padding; dialogs become
full-screen sheets with Cancel / title / action; every target at least 44×44
(checkboxes and the tree's chevron get a 44px hit area around a smaller
drawing); titles per §2.2; tables become lists; the pages panel a sheet from
the left; the meeting page's notes / transcript switch; the recording pill
and toasts above the tab bar and the safe area. The `touch:` Tailwind variant
(KG-18) stays for touch screens wider than 720px (tablets).

## 10. Dark mode

`next-themes` keeps following the system (`enableSystem`), light when
unknown, with the Appearance choice in Settings → My account. Every value is
in §2.1. Rules: the primary button is light ink with dark text; pills are
`--pill` indigo; the highlighter is 24% over the surface and its text is
always ink; native controls get `color-scheme: dark`; covers and code themes
have dark variants; images are not dimmed.

## 11. Accessibility

### 11.1 Contrast, computed

WCAG 2.x relative luminance; translucent dark values composited over the
surface they sit on (`--hover` → `#262536`, `--selected` → `#302F3E`, `--mark`
→ `#514D49`, `--accent-soft` → `#34324D`, `--late-soft` → `#3B2434`, all over
the dark card `#1B1A2B`; `--hover-ground` → `#232230` over `#121120`; dark
`--mark-edge` → `#8A8468`). Text needs 4.5:1, outlines, focus rings and
meaningful graphics 3:1.

| Foreground | on | Needs | Light | Dark |
|---|---|---|---|---|
| `--foreground` | card | 4.5 | `#1C1B2E` on `#FFFFFF`: **16.86** | `#E9E8F2` on `#1B1A2B`: **14.07** |
| `--foreground` | ground | 4.5 | on `#F4F4F8`: **15.37** | on `#121120`: **15.34** |
| `--foreground` | aside | 4.5 | on `#FAFAFC`: **16.17** | on `#1F1E30`: **13.44** |
| `--foreground` | selected | 4.5 | on `#EFEFF5`: **14.72** | on `#302F3E`: **10.79** |
| `--foreground` | mark | 4.5 | on `#FAEFA6`: **14.42** | on `#514D49`: **6.89** |
| `--ink-2` | card | 4.5 | `#474560` on `#FFFFFF`: **9.18** | `#C9C7DB` on `#1B1A2B`: **10.31** |
| `--ink-2` | selected | 4.5 | on `#EFEFF5`: **8.01** | on `#302F3E`: **7.91** |
| `--muted-foreground` | card | 4.5 | `#5C5A72` on `#FFFFFF`: **6.64** | `#A9A7BF` on `#1B1A2B`: **7.29** |
| `--muted-foreground` | ground | 4.5 | on `#F4F4F8`: **6.06** | on `#121120`: **7.96** |
| `--muted-foreground` | aside | 4.5 | on `#FAFAFC`: **6.37** | on `#1F1E30`: **6.97** |
| `--muted-foreground` | hover | 4.5 | on `#F6F6FA`: **6.16** | on `#262536`: **6.40** |
| `--muted-foreground` | selected | 4.5 | on `#EFEFF5`: **5.80** | on `#302F3E`: **5.60** |
| `--muted-foreground` | hover-ground | 4.5 | on `#E8E7F0`: **5.42** | on `#232230`: **6.68** |
| `--muted-foreground` | mark | 4.5 | on `#FAEFA6`: 5.68 | on `#514D49`: **3.58 ✗** → never used (§5.2) |
| `--faint` | card | 4.5 | `#6F6D87` on `#FFFFFF`: **4.98** | `#8F8DA7` on `#1B1A2B`: **5.32** |
| `--faint` | ground | 4.5 | on `#F4F4F8`: **4.54** | on `#121120`: **5.80** |
| `--accent-ink` | card | 4.5 | `#3F3B7D` on `#FFFFFF`: **9.84** | `#A5A0E6` on `#1B1A2B`: **7.14** |
| `--accent-ink` | aside | 4.5 | on `#FAFAFC`: **9.44** | on `#1F1E30`: **6.82** |
| `--accent-ink` | accent-soft (time chips) | 4.5 | on `#EDECF5`: **8.40** | on `#34324D`: **5.13** |
| `--event-ink` | accent-soft (has notes) | 4.5 | `#2B2A4A` on `#EDECF5`: **11.69** | `#E9E8F2` on `#34324D`: **10.11** |
| `--late` | card | 4.5 | `#B4232B` on `#FFFFFF`: **6.53** | `#FF8A8F` on `#1B1A2B`: **7.55** |
| `--late` | aside (Live, Now) | 4.5 | on `#FAFAFC`: **6.26** | on `#1F1E30`: **7.22** |
| `--late` | late-soft (Late) | 4.5 | on `#FDECEC`: **5.72** | on `#3B2434`: **6.24** |
| `--pill-foreground` | pill | 4.5 | `#FFFFFF` on `#1C1B2E`: **16.86** | `#E9E8F2` on `#2B2A4A`: **11.28** |
| `--pill-muted` | pill | 4.5 | `#C9C7DB` on `#1C1B2E`: **10.18** | on `#2B2A4A`: **8.27** |
| `--pill-foreground` | pill-2 | 4.5 | on `#34324F`: **12.24** | `#E9E8F2` on `#3A3858`: **9.16** |
| `--primary-foreground` | primary | 4.5 | `#FFFFFF` on `#1C1B2E`: **16.86** | `#1C1B2E` on `#E9E8F2`: **13.88** |
| white | accent (today badge) | 4.5 | `#FFFFFF` on `#3F3B7D`: **9.84** | `#1C1B2E` on `#A5A0E6`: **7.04** |
| `--input` (field edge) | card | 3 | `#8E8CA6` on `#FFFFFF`: **3.25** | `#6E6C86` on `#1B1A2B`: **3.38** |
| `--input` | aside | 3 | on `#FAFAFC`: **3.12** | on `#1F1E30`: **3.23** |
| `--input` | ground | 3 | on `#F4F4F8`: 2.97 ✗ → fields never on the ground (§3.2) | — |
| `--recording` | card | 3 | `#CD2B31` on `#FFFFFF`: **5.27** | `#FF6369` on `#1B1A2B`: **5.89** |
| `--recording-on-pill` | pill | 3 | `#F0676D` on `#1C1B2E`: **5.51** | `#FF6369` on `#2B2A4A`: **4.72** |
| `--mark-edge` | card | 3 | `#9C8B2E` on `#FFFFFF`: **3.42** | `#8A8468` on `#1B1A2B`: **4.54** |
| `--ring` | card | 3 | `#3F3B7D` on `#FFFFFF`: **9.84** | `#A5A0E6` on `#1B1A2B`: **7.14** |
| `--ring` | ground | 3 | on `#F4F4F8`: **8.97** | on `#121120`: **7.78** |

KI-2 puts these pairs in a test (`tests/web-console-next/src/tokens.test.ts`
reads `src/styles/globals.css`, composites, and asserts each threshold), so
a later colour change that breaks one fails CI.

### 11.2 Values the contrast check changed

| Was (board / KP-11) | Problem | Now |
|---|---|---|
| `--faint` `#77758F` (KP-11, said to be 4.5:1) | **4.44:1** on white, 4.05:1 on the ground | `#6F6D87`: 4.98 / 4.54 |
| highlighter swatch edge `#C2B24A` | 2.15:1 on white: the legend's swatch is the key to a meaning | `#9C8B2E`: 3.42 |
| "Coming up" block outline `#BDBBD3` (Meetings board) | 1.87:1: the block's edge is its only shape | `--input` `#8E8CA6`: 3.25 |
| field outline `#8E8CA6` on the ground | 2.97:1 | kept; fields never sit on the ground |
| muted text on the dark highlighter | 3.58:1 | text on the highlighter is always ink |
| the focus ring at 60% alpha (globals.css today) | ~2.6:1 on the ground | full-strength `--ring`, 2px, offset 2px |

The rail's current item differs from the others by fill (white on
`#F4F4F8`, 1.1:1) and an `--edge` ring (1.23:1), neither enough alone, and by
text colour (ink against muted, 2.5:1 between them). It therefore also turns
its label 700 and carries `aria-current="page"`: the weight change is the
non-colour cue.

### 11.3 Beyond contrast

- **Colour never alone:** highlighted sentences are also weight 500 and
  carry a visually hidden "New since you last looked:" before them; week
  blocks carry their status as text; "Late", "Recording", "Needs notes" are
  words; the current rail item is weight 700 and `aria-current`; the
  recording dot always sits beside the word "Recording" or a running time.
- **Targets:** 44×44 minimum for everything interactive on touch and under
  720px (rail items are 68×62; the plus 44; the account 40 on desktop, 44 on
  phones; tree rows 34px tall on desktop with pointer, 44px on touch; table
  checkboxes get a 44px cell hit area).
- **Focus:** visible on every control (§2.4), never removed; dialogs trap
  focus and return it; the composer's text area is focused on open; the
  rail's Find opens with the field focused.
- **Names and roles:** the rail and tab bar are `nav` landmarks; icon-only
  buttons have labels ("New note", "Previous week", "Pin this page", "More
  for this page"); glyphs that carry meaning (page or meeting) are
  `role="img"` with a label, the others `aria-hidden`; the week's blocks are
  buttons with `aria-pressed`; the kind filters are radio groups or
  `aria-pressed` groups as drawn; the switches `role="switch"`; the
  transcript is `aria-live="polite"` while live and announces only finished
  lines; "Moved to tomorrow" and toasts are `role="status"`.
- **Motion:** §2.4; the level bars stop under reduced motion.
- **Zoom and reflow:** at 320px CSS width (400% zoom on 1280px) nothing
  scrolls sideways except the week grid and the All pages table, which
  scroll inside themselves (the boards' `overflow-x: auto`).

## 12. Migrating without mixing looks

The rule: **at every merge, each screen shows one palette and one type
family.** Geometry (sizes, radii, layouts) may lag a screen's board for a
while; colours and type never mix. That is possible because every component
reads token names, so changing token values changes every screen at once.

1. **KI-1, tokenise (no visible change).** Every hard-coded colour in `src`
   (the editor's CSS, `page-editor.tsx`, `page-screen.tsx`, `lib/covers.ts`,
   `global-error.tsx`, the Tailwind arbitrary values like
   `bg-[var(--ink-mark)]`, KP-11's `ink.css` names) moves onto a token with
   today's value, and a test fails on any colour literal outside
   `src/styles/` and an allow-list (brand provider icons). After it, the
   palette lives in two files.
2. **KI-2, flip.** `globals.css` takes §2.1's values for every token;
   Familjen Grotesk loads once in `app/layout.tsx`; `ink.css` keeps only the
   unscoped helpers (`.mark`, `.switch`) and loses `.ink`;
   `home-view.tsx` and `capture-dialog.tsx` drop the `ink` class; the
   `components/ui` primitives take §3's shapes; icons and `theme-color`
   change. Every screen is now in the canvas's colours and type on the old
   frame. `.mz` stays on `/` and on sign-in until KI-10, which is the
   public face, a separate scope that never shares a screen with the app.
3. **KI-3, KI-4, the frame.** The rail, the card, the card bar, the account
   menu, the tab bar, then the pages panel. The old sidebar and top bar are
   deleted in KI-3, not hidden.
4. **KI-5 to KI-14, screen by screen**, each one PR that takes a screen
   fully to its board or to §8. Order: the screens people see first (Home
   and New note, Find, All pages, Meetings, the meeting page, Sign in), then
   the editor, Settings, the small surfaces, the desktop and phone windows.
5. **KI-15, KI-16:** audit and close-out. `ui-brief.md` drops its
   "until keeper-ink finishes" paragraph in KI-16.

Rejected: migrating screen by screen under `.ink` (KP-11's way) and removing
the scope at the end. The frame, menus, dialogs and toasts are shared by
every screen; a scoped migration would show a grey sidebar beside an ink
Home, a blue focus ring in an ink dialog, for weeks. Also rejected: one PR
that does everything (several thousand lines nobody can review).

## 13. Out of scope

- The landing page's palette (KI-C).
- New data the boards imply: recent pages' section, content-based composer
  suggestions, search snippets (KS1), calendar moves, Enhance undo (KC2).
  Each is cut or named in §7.
- Databases, public pages, comments, inbox screens: built by their epics to
  §8.9.
- A native (non-web) phone UI: the phone app is the hosted app (KG-D).
