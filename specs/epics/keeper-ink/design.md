# keeper-ink — design

The canvas "Keeper app modernization", subtitled "Memorize, the app in its own
colours", was approved by the owner on 2026-12-17 (Claude Design artifact
`ab6f3e44-6854-462f-85e5-f9bfa7257d41`; it opens only for the owner). Its ten
boards are copied, verbatim, into [`design/`](design/) so that anyone can open
them; [`design/README.md`](design/README.md) lists them. This document turns
them into a specification for the app as it stands after keeper-core KP-12.
Where a board and this document disagree, this document wins, and says why at
the place it departs. The largest departure is the owner's: **every board
draws an icon rail; the app keeps its sidebar** (decided 2026-12-19, §6).

Every decision below names the alternative it rejected. Values are exact: they
come from the boards' CSS and from `apps/web-console-next/src/styles/globals.css`
as KP-12 (PR #88) left it. Paths are relative to `apps/web-console-next/src`
unless they start with a top-level directory.

## 0. Where the app stands (as built, 2026-12-21, after #88)

- **One palette.** KP-11 (#87) dressed Home and New note under `.ink`; KP-12
  (#88) made the canvas's palette the app's own tokens in
  `styles/globals.css`, light and dark: ink `#1C1B2E`, muted `#5C5A72`, faint
  `#77758F`, field outline `#8E8CA6`, hairline `#EAE9F1`, hover `#F6F6FA`,
  selected `#EFEFF5`, the ground `#F4F4F8` (as `--sidebar`), the highlighter
  `--ink-mark` `#FAEFA6`, late `--ink-late` `#B4232B` on `#FDECEC`, ring
  `#3F3B7D`, ink primary buttons, an ink toast, a 38% ink overlay, 10px
  corners (`--radius`), and Familjen Grotesk loaded once in `app/layout.tsx`.
  Dark is an ink-tinted near-black (card `#181720`, sidebar `#1E1D28`,
  popover `#242330`). `.ink` sets nothing; `styles/ink.css` keeps only
  `.ink-mark` and `.ink-switch`. Links are ink and underlined (the button's
  `link` variant).
- **The sidebar kept its layout** (owner, 2026-12-19) and took the canvas's
  look (`components/app/sidebar.tsx`, `components/pages/sidebar-pages.tsx`):
  the ground, 34px semibold rows with 10px corners, the current row a white
  card with a `--sidebar-edge` ring, New note as an ink pill, the
  waiting-for-notes count in the highlighter. Inside `.sidebar-scope` the
  tree's hover and current take the sidebar's own fills. Rows, top to
  bottom: the workspace switcher; New note, Search, Home, New meeting,
  Meetings (`lib/nav.ts`); Favorites and the page tree; Trash; Settings,
  Invite members. Collapsible with `cmd-\`; a drawer (`components/ui/sheet.tsx`)
  under 768px.
- **Not done by #88**, which this epic does: the content area is still a
  plain white pane beside the sidebar (no card on the ground), with the 44px
  frame top bar (`components/app/topbar.tsx`); every screen keeps its old
  geometry (sizes, spacing, layouts); a few colours are still literals
  (`components/editor/editor.css`, `page-editor.tsx`, `page-screen.tsx`,
  `lib/covers.ts`, `app/global-error.tsx`, `app/icon.svg` `#37352F`,
  `lib/web-manifest.ts` `#191919`, and dark `--destructive-foreground`
  `25 25 25`, the old grey); `--faint` `#77758F` is 4.44:1 on white though its
  comment says 4.5:1; the highlighter edge `#C2B24A` is 2.15:1; the focus ring
  is drawn at 60% alpha with a 1px offset; there is no contrast test.
- **`.mz`** (`styles/memorize.css`) still dresses the landing page at `/` and
  log in / sign up (`components/auth/auth-shell.tsx`) in a lilac palette.
- **Screens:** under `/w/[workspace]`: `home` (`components/home/*`),
  `meetings` (`components/meetings/meetings-screen.tsx`), `pages`
  (`components/library/library-screen.tsx`), `p/[pageId]`
  (`components/pages/page-screen.tsx`, the BlockNote editor in
  `components/editor/*`, and on a meeting's page
  `components/meetings/meeting-panel.tsx`); quick find
  (`components/app/search-dialog.tsx`), New note
  (`components/capture/capture-dialog.tsx`), Settings
  (`components/settings/settings-dialog.tsx`). Outside the frame: `login`,
  `signup`, `welcome`, `create-workspace`, `invite/[token]`, `auth/callback`,
  `connect`, `quick-note`, `desktop/call`, `calendar/connected`,
  `integrations/github/connected`, `not-found`, `error`.
- **Not built yet, so not restyled here:** databases, public pages, comments,
  history, the inbox. §8.9 gives the rules those epics build to.
- **Tests** (`tests/web-console-next`, jest, no DOM): every rule a task adds
  goes in a plain `.ts` module and is tested there.

## 1. What the canvas decided

1. **Ink on paper.** One near-black indigo ink (`#1C1B2E`) for text and the
   one strong fill (primary buttons, the recording bar, toasts). A pale
   lavender ground (`#F4F4F8`) holds the app; the work sits on a white card
   with a 26px radius.
2. **One highlighter.** `#FAEFA6` marks what is new since you last looked,
   what is suggested, and what still needs notes.
3. **Red means recording, or late** (one exception, §5.1).
4. **One accent, used sparingly.** `#3F3B7D` for focus rings, links inside a
   sentence, today's date badge and Enhance's time chips. Buttons are ink.
5. **Familjen Grotesk** for everything, at 400, 500, 600 and 700.
6. **Navigation**: the boards draw an icon rail. **Not adopted**: the owner
   kept the sidebar (§6). Its look (the ground, white current row, ink New
   note) is the rail's, which #88 built.
7. **Rows are one line, 44–52px tall, 12px radius**; screens have one big
   title; secondary lines are data, not explanations.

## 2. Tokens

The token names are the ones in `globals.css` after #88; this epic adds a few
(marked **new**, added by KI-1) and changes four values (§11.2). Solid colours
stay RGB channels where Tailwind applies an alpha (`--primary`, `--ring`,
`--background`, `--card`, `--popover`, `--sidebar`, `--destructive*`,
`--toast*`). In the rest of this document a token is named by its CSS
variable.

### 2.1 The set

| CSS variable | Role | Light | Dark |
|---|---|---|---|
| `--sidebar` | the ground: the sidebar, behind the card, panels that sit on the ground | `244 244 248` (`#F4F4F8`) | `30 29 40` (`#1E1D28`) |
| `--background`, `--card` | the card (the work), phone screens, dialogs | `#FFFFFF` | `#181720` |
| `--popover` | menus, popovers | `#FFFFFF` | `#242330` |
| `--aside` **new** | side panels inside the card: transcript, the selected meeting | `#FAFAFC` | `#1E1D28` |
| `--sidebar-edge` | the card's 1px outline, the current row's ring, secondary button ring | `#DEDDEA` | `rgba(255,255,255,0.08)` |
| `--border` | hairlines inside the card | `#EAE9F1` | `rgba(255,255,255,0.09)` |
| `--foreground` | ink: text, primary fill | `#1C1B2E` | `#E9E8F2` |
| `--ink-2` **new** | quiet labels that are actions ("All pages", "Record a meeting instead") | `#474560` | `#C9C7DB` |
| `--muted-foreground` | dates, places, counts, headers | `#5C5A72` | `#A9A7BF` |
| `--faint` | placeholders, empty states | **`#6F6D87`** (was `#77758F`) | `#8F8DA7` |
| `--input` | field outlines, checkbox and radio edges, a switch that is off | `#8E8CA6` | `#6E6C86` |
| `--hover` / `--selected` | row hover / pressed, segmented track, quiet fill | `#F6F6FA` / `#EFEFF5` | `rgba(255,255,255,0.05)` / `0.09` |
| `--sidebar-hover` / `--sidebar-current` | the sidebar's hover / current row | `#E8E7F0` / `#FFFFFF` | `rgba(255,255,255,0.06)` / `0.10` |
| `--primary` / `--primary-foreground` | primary button; checked switch, checkbox, radio | `28 27 46` / `255 255 255` | `233 232 242` / `28 27 46` |
| `--toast` / `--toast-foreground` | the recording bar, the selection toolbar, toasts | `28 27 46` / `255 255 255` | `44 43 60` / `255 255 255` |
| `--toast-muted` **new** | secondary text in a toast | `#C9C7DB` | `#C9C7DB` |
| `--toast-2` **new** | a secondary button in a toast ("Undo") | `#34324F` | `rgba(255,255,255,0.12)` |
| `--ring` | focus ring; links in a sentence; today's badge; time chips | `63 59 125` (`#3F3B7D`) | `165 160 230` (`#A5A0E6`) |
| `--accent-soft` **new** | time chips, "has notes" in the week, a focused field's halo | `#EDECF5` | `rgba(165,160,230,0.18)` |
| `--ink-mark` | the highlighter | `#FAEFA6` | `rgba(250,239,166,0.24)` |
| `--ink-mark-edge` | the highlighter's swatch and badge outline | **`#9C8B2E`** (was `#C2B24A`) | `rgba(250,239,166,0.5)` |
| `--recording` **new** | recording dots, the now line, the stop square | `#CD2B31` | `#FF6369` |
| `--recording-on-toast` **new** | the recording dot in a toast | `#F0676D` | `#FF6369` |
| `--ink-late` / `--ink-late-bg` | "Late", "Live", "Now", "Recording" as text / the fill behind "Late" | `#B4232B` / `#FDECEC` | `#FF8A8F` / `rgba(255,99,105,0.14)` |
| `--event-ink` **new** | text on a "has notes" block | `#2B2A4A` | `#E9E8F2` |
| `--destructive*` | only the final button of an irreversible delete (§5.1) | `229 72 77` / `205 43 49` / `255 255 255` | `255 99 105` / `255 99 105` / **`28 27 46`** (was `25 25 25`) |
| `--overlay` | behind a dialog | `rgba(28,27,46,0.38)` | `rgba(8,8,14,0.6)` |
| `--shadow-float` | dialogs, menus | as #88 | as #88 |
| `--shadow-toast` **new** | toasts and the recording bar | `0 14px 34px -10px rgba(28,27,46,0.45)` | `0 14px 34px -10px rgba(0,0,0,0.6)` |
| `--radius` | the base corner | `10px` | |

Retired and still to go (KI-1): the literals listed in §0, and the unused
`--secondary`, `--muted`, `--accent` aliases once nothing reads them. A test
greps `src` for the old Notion values (`#37352F`, `rgba(55,53,47,…)`,
`#2F6FEB`, `#5B8DEF`, `#191919`, `25 25 25`) and fails on any colour literal
outside `src/styles/` and a short allow-list.

**Decision: keep #88's names, add only what boards need.** Rejected: renaming
`--sidebar` to `--ground` and `--ink-mark` to `--mark` (churn across every
file #88 just touched, for nothing a member sees).

**Decision: the dark set is #88's.** It keeps the roles with an ink-tinted
near-black; this epic only adds values for the new roles. Note the dark card
(`#181720`) is darker than the dark ground (`#1E1D28`): the card reads as a
recess, not a raised sheet. Kept, because #88 shipped it and every pair still
meets AA (§11.1); KI-F asks the owner.

### 2.2 Type

Familjen Grotesk (variable), loaded once in `app/layout.tsx` since #88;
fallbacks `ui-sans-serif, -apple-system, …`. Mono only in code. Times and
counts tabular. The root stays 16px; the body's UI size becomes 15px (it is
14px).

| Role | Desktop | Phone (<768px) | Where |
|---|---|---|---|
| Screen title | 50px / 1.04, 700, −0.025em | 34px / 1.1, 700, −0.02em | All pages, Meetings |
| Sign-in heading | 44px / 1.05, 700, −0.025em | 34px | Sign in, Check your email |
| Page title | 42px / 1.08, 700, −0.025em | 28px / 1.12, 700, −0.02em | a page, a meeting |
| Greeting | 34px / 1.1, 700, −0.02em | 28px / 1.1 | Home |
| Panel title | 28px / 1.12, 700, −0.02em | 22px | the selected meeting |
| Heading in a page | h1 28 / h2 22 / h3 18, 700, −0.01em | h2 20 | the editor |
| Section heading | 20px, 700, −0.01em | 19px | Home |
| Lead | 19px / 1.55 (500 when highlighted) | 17px / 1.5 | the day brief |
| Writing | 21px / 1.5 | 20px / 1.45 | the composer, the Find field (500) |
| Page body | 17px / 1.6 | 18px / 1.45 | the editor |
| Row title | 16px, 600 (17px for the next meeting) | 16px | rows, results |
| UI text | 15px, 400–600 | 15–16px | fields, buttons (700 primary, 600 others) |
| Sidebar row | 14px, 600 (as #88) | 15px | the sidebar |
| Secondary | 14px | 14px | places, times |
| Small label | 13px, 600 | 13px | headers, legend, status words |
| Key | 12px, 600, on `--selected`, radius 5 | hidden on touch | `kbd` |

Rejected: Inter or the system stack for UI text (the boards set everything in
Familjen; #88 already did).

### 2.3 Radii, spacing, elevation

- **Radii:** 4 (the highlighter on text), 6 (chips, kbd), 9 (quiet buttons,
  segments, week blocks), 10 (`--radius`: sidebar rows, the tree, menus'
  rows), 12 (rows on the card, fields), 14 (composer options, sign-in fields
  and buttons, menus), 20 (the write field), 22 (dialogs, the recording bar),
  26 (the card), full (pill buttons, avatars).
- **Spacing** steps (px): 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 36,
  44, 64. The card's padding: 64/28/72 on Home (a 700px column); 44 44 36 48
  on list screens; the editor 36 48 40 in a 760px column. Home's sections are
  44px apart, a heading 14px from its content.
- **Elevation:** shadows only on what floats: dialogs and menus
  (`--shadow-float`), toasts and the recording bar (`--shadow-toast`), the
  chosen segment (`0 1px 2px rgba(28,27,46,0.18)`). The card has an outline,
  not a shadow.

### 2.4 Focus and motion

- **Focus:** `outline: 2px solid rgb(var(--ring)); outline-offset: 2px` on
  `:focus-visible` everywhere (the boards' rule). Today it is
  `rgb(var(--ring) / 0.6)` with a 1px offset: 3.32:1 on white and 3.19:1 on
  the ground, just over the 3:1 a focus indicator needs; KI-1 makes it full
  strength (9.84:1 and 8.97:1), the boards' value. Fields turn
  their border `--ring` and add a 3px `--accent-soft` halo. The composer's
  text area shows no outline (the dialog is the cue).
- **Motion:** switches 120ms; the highlighter fades over 1000ms; dialogs
  fade and scale 150ms; the recording level bars 1s alternate; the sidebar's
  collapse 200ms (as built). `prefers-reduced-motion` stops all of it.

## 3. Components

### 3.1 Buttons

| Kind | Look | Size | Use |
|---|---|---|---|
| Primary | `--primary` fill, `--primary-foreground` text, 700 | 44px tall, radius full, 20px padding (48–52px on sign-in, in the composer and on phones) | the one main action on a screen or dialog |
| Secondary | white (card) fill, 1.5px `--sidebar-edge` inset ring, 600 | 44–46px, radius full or 12 in a bar | the second action ("Take notes and record") |
| Quiet | no fill; `--muted-foreground`, 600, 14px; hover `--selected` fill and ink text | 36px (44px touch), radius 9 | "Move to tomorrow", "Close", "Load more" uses `--selected` fill |
| In a pill | white fill and ink text (primary), `--toast-2` fill (secondary) | 40–44px, radius 12–14 | Stop, Undo, Open the page |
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
on the ground (`--input` is 2.97:1 on `--sidebar`, §11.2). Selects match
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
  The chosen row of a radio list takes `--sidebar` fill (the composer).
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
| Late | 13px 700 `--ink-late` on `--ink-late-bg`, radius 7 | a to-do past its day (`lib/todos.ts` `isLate`) |
| Recording, Live | 13–14px 700 `--ink-late`, a 7–8px `--recording` dot | a meeting in state `recording`; the live socket's state |
| Needs notes | 13px 600 ink on `--ink-mark`, radius 6 | a recorded meeting with `notesAt === null` (`lib/meetings-week.ts` `needsNotes`) |
| Suggested | 13px 600 ink on `--ink-mark`, radius 6 | the composer's suggestion |

Rejected: dropping them for colour alone (fails §11.3, colour is not the only
cue). The sidebar's waiting-for-notes count (`WaitingBadge`) stays as #88
drew it, in the highlighter with an `--ink-mark-edge` ring: it is a count the
member acts on, not decoration, and it already says "N waiting for notes" to
a screen reader.

### 3.6 Pills and toasts

The recording bar (§7.6), the selection toolbar (§7.4) and every toast
(`components/ui/toast.tsx`) are pills: `--toast` fill, `--toast-foreground`
text, radius 18–22, `--shadow-toast`, 8–10px padding with 20px on the left,
one line of 15px 600 text and at most two buttons. Toasts sit bottom-centre,
36px above the bottom edge (above the safe area on phones), `role="status"`.

### 3.7 Dialogs, menus, popovers

Dialogs: centred horizontally, 64–96px from the top (they open where the eye
is, not mid-screen), max width 700–720px, radius 22, `--shadow-float`,
overlay `--overlay`. The header is one line: a 15px 600 muted title on the
left, actions and "Close" (a word, 44px tall) on the right; sections are
separated by `--border` hairlines. On phones (<768px) a dialog is a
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
with an M cut out), which is exactly the boards' mark. The sidebar does not
show it (its header is the workspace switcher, as built). On sign-in it is
30px in ink beside the word "Memorize" (20px 700). The favicon
(`app/icon.svg`) and the PWA icons (`public/icons/*.png`, from
`pnpm -F @saas/web-console-next icons`) change their fill from the retired
`#37352F` to ink `#1C1B2E` (favicon dark: `#E9E8F2`). The deploy smoke's
`<meta name="application-name" content="Memorize">` is untouched. Rejected:
the accent `#3F3B7D` for the icons (the boards colour the mark accent only on
the rail, which is not built; KI-E asks the owner).

## 5. Colour rules

### 5.1 Red

Red is for something that is recording, and for something late. The one
exception: the final button of a confirm dialog that deletes for good (purge
from trash, delete a workspace, remove a member, discard unsynced changes)
is `--ink-late` text on `--ink-late-bg`, never a red fill. Everywhere else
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
week; Enhance's time chips (`--ring` on `--accent-soft`).
Hover on a link turns it accent (`a:hover`), the boards' rule.

## 6. The frame: the sidebar, not the rail

**Owner's decision, 2026-12-19:** keep the sidebar's layout, page tree
included; do not build the canvas's icon rail. #88 restyled the sidebar to
the rail's look. Every board draws the rail (and the Pages and Meeting boards
a page-tree column beside it); in the app, **the sidebar takes the place of
both**, and each board's card sits to its right.

### 6.1 The sidebar (as built by #88)

240px on `--sidebar` (the ground), rows from `lib/nav.ts` and
`components/pages/sidebar-pages.tsx`: the workspace switcher (48px header);
New note (ink pill, 40px); Search, Home, New meeting, Meetings; Favorites
and the page tree; Trash; Settings, Invite members (admins). Rows 34px, 10px
corners, 14px 600 `--muted-foreground` with 18px icons; hover
`--sidebar-hover` and ink; the current row `--sidebar-current` with a 1px
`--sidebar-edge` ring and `aria-current`. Collapses with `cmd-\` (state on
`<html data-sidebar>`, `lib/sidebar-state.ts`).

KI-1 adds one thing to it: the current row's label turns 700. Its fill and
ring differ from the ground by 1.1:1 and 1.22:1, and its ink label from a
muted label by 2.5:1, none of them enough alone; weight is the non-colour cue
(§11.3). Nothing else in the sidebar changes in this epic.

"Favorites" stays "Favorites": the boards' word "Pinned" / "Pin" is adopted
only if the owner asks (KI-A, resolved).

### 6.2 The card (KI-2)

#88 left the content as a plain white pane against the ground. Every board
draws it as a card, and the card is what makes the ground read as paper, so
KI-2 builds it:

- `main` becomes a card: `--card` fill, a 1px `--sidebar-edge` outline,
  radius 26, margin 10px top, right and bottom (and 10px left when the
  sidebar is collapsed), scrolling inside itself. Under 768px there is no
  card: the screen is `--card` edge to edge (the phone boards are white).
- The frame's 44px top bar (`components/app/topbar.tsx`) moves inside the
  card. On a page or a meeting it is the board's **card bar**, 56px:
  padding 0 20px 0 28px; the breadcrumb (14px muted, " / " between
  ancestors, the current page ink 600, truncating from the left); on the
  right the save state from `components/app/sync-indicator.tsx` ("Saved",
  "Saving…", "Offline", "N not synced"), the favourite star
  (`aria-pressed`), and "More for this page". On Home, Meetings and All pages
  there is no bar: the "open sidebar" button (shown when collapsed or on a
  phone) sits at the card's top-left corner, 40px, quiet. The bar keeps no
  border until the card has scrolled, as today.
- The screen's portal slots (`Frame.topbar.title`, `.actions`) keep their
  names, so screens do not change for it.

**Decision: build the card.** Rejected: leaving the white pane (every board,
desktop and phone, draws the card; without it the ground is only the
sidebar's colour) and a shadowed card (the boards give it an outline only).

### 6.3 Each drawn screen in the sidebar frame

| Board | The rail column becomes | The second column (if drawn) becomes | The card |
|---|---|---|---|
| Home, New note, Find | the sidebar, Home current | — | as drawn; New note and Find are dialogs over it |
| Meetings | the sidebar, Meetings current | — | as drawn, its aside inside the card |
| All pages | the sidebar, no row current (All pages is reached from the tree's "All pages" row and Home's link) | the sidebar's Favorites and tree (the board's "Pinned" and "Pages") | as drawn |
| Meeting page | the sidebar, the meeting current in the tree | the same sidebar | the card bar, the article, the transcript aside |
| Sign in | no sidebar (outside the app) | — | the board's own two columns |

The boards' rail controls map to the sidebar: the plus → New note (the ink
pill); Find → Search (`cmd-K`); the account circle → the workspace switcher's
menu (workspaces, Create workspace, Settings, Install app, Log out) and the
Settings row. Nothing the sidebar offers moves or goes.

### 6.4 Phones (under 768px): the drawer stays

The phone boards draw a bottom tab bar (Home, Meetings, a centre New note
capsule, Pages, Find). **Not built:** the drawer already reaches every one of
those, plus the tree, Favorites, Trash, Settings and the switcher, which a
five-tab bar cannot hold. What the drawer cannot do is put the app's main
action one tap away, so:

- the phone's top bar keeps the ☰ (opens the drawer) on the left and adds a
  **New note** button on the right: a 44×36 ink capsule with a white plus,
  `aria-label="New note"`, the tab bar's centre button moved up;
- the account circle the phone boards put in Home's header is not added (the
  switcher is the drawer's first row).

The breakpoint stays the app's 768px (the boards' 720px rule belonged to the
rail). Rejected: the tab bar beside the drawer (two navigation systems on one
screen, against the owner's choice to keep one) and the tab bar instead of
the drawer (it would drop the tree, which the owner kept).

### 6.5 Keyboard

`cmd-K` Search / Find, `cmd-\` the sidebar, `cmd-,` Settings
(`lib/shortcuts.ts`, unchanged). `Escape` closes any dialog, menu or sheet and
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
| Write field "Write anything" + "Memorize finds the page for it" | opens the composer | the right-hand line reads "Memorize finds the page for it" (the board) instead of KP-10's wording; hidden under 768px |
| Today: the brief | `POST …/day` `brief.sentences` | sentence parts that link to pages stay links |
| Highlighted sentences, "Highlighted is new since you last looked" | **partly served.** The server says what the brief is; it does not know what this member has seen. KI-3 adds `lib/seen-brief.ts`: the sentences last shown are kept in `localStorage` per member, workspace and day (`keeper:<usr>:<org>:seen-brief:<YYYY-MM-DD>`, registered for the sign-out wipe, `lib/local-registry.ts`); a sentence not in that set is highlighted until the member has had the screen visible for 5 seconds, then recorded as seen. Today's 2.6s in-tab flash goes. | the legend line (13–14px muted, a 20×11 swatch with `--ink-mark-edge` outline) shows only when something is highlighted; "Updated 2 minutes ago" is `statusLine(writtenAt)` |
| "What changed" toggle | `changes` | kept as a quiet button; the board does not draw it, but it is how a member reads what the highlight summarises |
| Next meeting: "15:30", title, "45 minutes with Asha, Tomás and Linh", "Open the notepad" | `next` from `/day`; duration and names from the calendar event with the same key (`useDayEvents`, `CalendarEvent.attendees`, first names, the member left out, "and N others" past three) | the attendees line is new; without a calendar connection the line is omitted |
| To do today, "2 left" / "Nothing left for today" | `GET …/todos` (KG-27), `lib/todos.ts` | rows 44px, 26px checkbox, source line ("From Design review, 10 Dec") links to the meeting's page |
| Late | `isLate` | as §3.5 |
| Move to tomorrow → "Moved to tomorrow. Undo" | `PATCH …/todos/{id}` `dueDay` | the board shows the Undo inline under the list (`role="status"`), not a toast: adopted, because the toast covers the list on phones |
| Add something for today | `POST …/todos` | 44px field + "Add" (`--selected` fill, 12px radius) |
| Recent pages, "All pages" | `GET …/recents`; `GET …/meetings` (state, `notesAt`) joined by `pageId` | rows 48px with a document or meeting (waveform) glyph; the secondary line is the time ("2 hours ago"); for a meeting with no notes "Recorded yesterday, no notes yet". **Cut:** the board's section name before the time ("Product, 2 hours ago"): recents do not carry the top-level page (the library does, as `root`); adding it is a pages-worker change outside this epic, so the line is the time alone |

**Phone:** the header as the board draws it, without the account circle (the
workspace menu is in the drawer); the write field
58px, radius 18; Today's brief 17px; the next meeting as one bordered row
(time, title, "Open the notepad" as an underlined link); to-dos as 52px rows
with hairlines, the checkbox inside a 44px target; no recent pages (the
phone board omits them; they are in the drawer's Recent and the tree).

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
a pill (§3.6): "2 pages selected", Add to favorites (the board says "Pin"; the app
keeps its word, KI-A), Move to trash, Clear (`--toast-muted`
text). The table: 52px rows, 13px 600 muted headers, `--border` hairlines,
selected rows `--sidebar` fill; columns: checkbox, Title (glyph + title 600 +
a status word: "Recording" when the meeting's `state` is `recording`,
"Needs notes" per `needsNotes`), Section (`PublicLibraryPage.root.title`, or
"Top level"), Created by (`ownerName`: the column was "Owner"; the board's
"Created by" is the truer name for `createdBy`), Last edited (right-aligned,
the sort button). "Load more" is a `--selected` button, centred.

**Phone:** the controls wrap; the table becomes a list of 52px rows (title,
then "Section · time" in muted), with selection by long-press replaced by a
"Select" quiet button in the header; the tree is in the drawer (§6.4).

### 7.5 Meetings, the week (`design/meetings.html`)

**Exists:** `components/meetings/meetings-screen.tsx`, `lib/meetings-week.ts`
(KG-24): the week grid with statuses, the waiting list, the selected
meeting's panel with Take notes, Take notes and record, the auto-record
switch and the template select.

**Changes and bindings:**

- Header: "14 to 18 December" (16px muted, `weekLabel`), "Meetings" (50px);
  on the right, previous / "This week" / next as `--selected` buttons
  (40px, radius 10).
- The waiting band (`--sidebar` fill, radius 18): its heading, highlighted,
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
  (`--accent-soft`, `--event-ink`), needs notes (`--ink-mark`, ink), coming up
  (card fill, **1.5px `--input` ring**, was `#BDBBD3` on the board, §11.2),
  selected (`--event-ink` fill, white text, a 3px card and 5px
  `--event-ink` double ring); each block's second line is its status word
  ("Notes ready", "Needs notes", "Not recorded" when the event's prefs say
  `autoRecord: false`), and the block is a button with `aria-pressed`.
  The now line: 1.5px `--recording` across today, "Now 13:20" in `--ink-late`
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

- The sidebar on the left (§6.1), this meeting current in its tree (the
  board's second column is the sidebar's tree; its rail column is not built).
- The card's top bar (§6.2): breadcrumb, Saved, the favourite star
  (the board's "Pin this page"), More.
- The article: max 760px, 36px 48px padding; title 42px; the meta line
  "Today, 15:30, with Asha, Tomás and Linh" (15px muted) from
  `meeting.calendarEvent` (`startsAt`, `attendees`), else from `startedAt`
  alone ("Today, 15:30"). Body per §2.2.
- **The recording bar moves** from under the title to a pill (§3.6) sticky
  20px above the bottom of the card's main column, centred. Three states:
  - recording: a `--recording-on-toast` dot, "Recording 12:48" (17px 700
    tabular), the level as six 3px bars (`--toast-muted`, animated, still
    under reduced motion), the upload line in `--toast-muted` ("Mic and call,
    all parts saved" from `uploadLine` and the capture sources), and "Stop"
    (white button, a red square);
  - stopped: "Recorded 12:48. The transcript is ready." (or "Transcribing…"
    until it is), "Template" select on `--toast-2`, "Enhance notes" (white);
  - enhanced: "Notes enhanced from the transcript." and "Record more".
  "Share a tab's audio" (Chromium only) and the consent notice stay, as the
  first click of Record asks them, in dialogs per §3.7.
- **The transcript aside** (340px+, `--aside`): "Transcript" (18px 700),
  "Live" (`--ink-late`, dot) while live or "12 min 48 s" after; segments with the
  speaker (14px 700) and time (muted tabular) above 15.5px text; the line
  still being heard in `--muted-foreground`. Enhance's time links
  (`#t=mm:ss`, `lib/meetings/stamps.ts`) render as chips: 13px 600
  `--ring` on `--accent-soft`, radius 6.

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
saved", and a 52px "Stop".

### 7.7 Sign in (`design/sign-in.html`)

**Exists:** `components/auth/login-screen.tsx` in `AuthShell` (`.mz`), at
`/login` and, with other words, `/signup`; OAuth buttons for configured
providers; the code step with "Dev code" on stage; "Use a different email".

**Changes and bindings:** the `.mz-auth` shell is replaced by the board's
split: a left column (padding 40px 32px 48px) with the lock-up top-left (the
30px mark and "Memorize"), a centred 400px column, and at the foot one line
"New here? Signing in with a new email makes your account."; the right
column (≥ 900px wide windows only) is the paper: `--sidebar` with ruled lines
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
   top bar (§6.2); the column as §7.6; the title 42px; body 17px/1.6;
   headings h1 28 / h2 22 / h3 18, 700; links `--ring` underlined at 3px
   offset; inline code on `--selected` radius 4; code blocks on `--sidebar`,
   radius 12, the existing light/dark code themes re-tinted to the ink
   palette; callouts `--sidebar` fill radius 14 (their colour options map to
   the palette); to-do blocks the 16px checkbox; quotes a 3px `--input` bar;
   the BlockNote side menu, slash menu, formatting toolbar and link popover
   as menus (§3.7), Mantine's theme variables set from the tokens; the text
   selection `--ink-mark`; covers keep their six presets re-tinted in the
   palette (`lib/covers.ts`: sand, sky, sage, rose, slate, dusk become the
   ground, accent-soft, mark and three ink tints); the icon and cover pickers
   as popovers; the trashed and schema banners as one line on `--sidebar`
   with one button.
2. **Settings** (`components/settings/*`): the dialog per §3.7 at the size it
   has (min(1150px, 100vw−100px) × 80vh, full screen on phones), radius 22;
   its left nav on `--sidebar` with the sidebar's rows (34px, radius 10, current
   = white card + `--sidebar-edge` ring + 700, as the sidebar since #88); each section a 28px title and groups of
   one-line rows (label left, control right) separated by hairlines; switches
   and selects per §3; Members as a table like All pages; Meeting templates,
   Agents (connections with Revoke), Calendar, device transcription,
   Unsynced changes in the same row language; destructive actions per §5.1.
3. **Trash** (`components/pages/trash-popover.tsx`): a popover from the
   sidebar's Trash row (420px, max 70vh): a filter field, rows (glyph, title, "N days
   left" muted, `--ink-late` under 7 days), Restore (quiet) and Delete for good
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
   `--sidebar` with the call's name, "Take notes" (primary) and "Not now"; the
   native title bar takes `theme-color` from `--sidebar` (light `#F4F4F8`,
   dark `#121120`; `lib/web-manifest.ts` `THEME_COLOR_*`).
8. **The phone app** (KG-13, the same hosted app in Tauri): the §6.4 layout;
   the top bar and the drawer pad by the safe area; the recording pill stays above the
   home indicator.
9. **For epics not built yet:** databases (keeper-databases) use the All
   pages table (§7.4) for the table view, week-grid blocks (§7.5) for the
   calendar view, 14px-radius cards on `--sidebar` for the board view, and the
   page column for the row page; public pages (keeper-sharing KS4) use the
   page column on a white page with the lock-up at the top and no sidebar;
   comments and the inbox (keeper-collab) use rows and the aside. Those
   epics own those screens; this section is the rule they build to, and each
   of their design docs should point here.
10. **The landing page** (`/`, `.mz`): out of scope; KI-C asks the owner
   whether it moves to the ink palette too.

## 9. Phone layouts in one place

Under 768px: the drawer (§6.4) and the top bar's New note capsule; no card;
22px side padding; dialogs become full-screen sheets with Cancel / title /
action; every target at least 44×44 (checkboxes and the tree's chevron get a
44px hit area around a smaller drawing); titles per §2.2; tables become
lists; the meeting page's notes / transcript switch; the recording bar and
toasts above the safe area. The `touch:` Tailwind variant (KG-18) stays for
touch screens wider than 768px.

## 10. Dark mode

`next-themes` keeps following the system, light when unknown, with the
Appearance choice in Settings → My account. Every value is in §2.1 (#88's
dark set, plus the new roles). Rules: the primary button is light ink with
dark text; the toast is the raised indigo `#2C2B3C`, never light ink (a light
recording bar would glare through a meeting); the highlighter is 24% over the
surface and its text is always ink; native controls get `color-scheme: dark`;
covers and code themes have dark variants; images are not dimmed.

## 11. Accessibility

### 11.1 Contrast, computed

WCAG 2.x relative luminance, on #88's values with this epic's changes;
translucent dark values composited over what they sit on (`--hover`,
`--selected`, `--ink-mark`, `--accent-soft`, `--ink-late-bg` over the dark
card `#181720`; `--sidebar-hover` over the dark ground `#1E1D28`; `--toast-2`
over `#2C2B3C`; the composite is the hex shown). Text needs 4.5:1; outlines,
focus rings and meaningful graphics 3:1. ✗ marks a pair that fails and is
therefore never used (§11.2).

| Foreground | on | Needs | Light | Dark |
|---|---|---|---|---|
| `--foreground` | card | 4.5:1 | `#1C1B2E` on `#FFFFFF`: **16.86** | `#E9E8F2` on `#181720`: **14.62** |
| `--foreground` | ground (`--sidebar`) | 4.5:1 | `#1C1B2E` on `#F4F4F8`: **15.37** | `#E9E8F2` on `#1E1D28`: **13.70** |
| `--foreground` | `--aside` | 4.5:1 | `#1C1B2E` on `#FAFAFC`: **16.17** | `#E9E8F2` on `#1E1D28`: **13.70** |
| `--foreground` | `--popover` | 4.5:1 | `#1C1B2E` on `#FFFFFF`: **16.86** | `#E9E8F2` on `#242330`: **12.73** |
| `--foreground` | `--selected` | 4.5:1 | `#1C1B2E` on `#EFEFF5`: **14.72** | `#E9E8F2` on `#2D2C34`: **11.36** |
| `--foreground` | `--ink-mark` | 4.5:1 | `#1C1B2E` on `#FAEFA6`: **14.42** | `#E9E8F2` on `#4E4B40`: **7.19** |
| `--ink-2` | card | 4.5:1 | `#474560` on `#FFFFFF`: **9.18** | `#C9C7DB` on `#181720`: **10.72** |
| `--ink-2` | `--selected` | 4.5:1 | `#474560` on `#EFEFF5`: **8.01** | `#C9C7DB` on `#2D2C34`: **8.33** |
| `--muted-foreground` | card | 4.5:1 | `#5C5A72` on `#FFFFFF`: **6.64** | `#A9A7BF` on `#181720`: **7.58** |
| `--muted-foreground` | ground (`--sidebar`) | 4.5:1 | `#5C5A72` on `#F4F4F8`: **6.06** | `#A9A7BF` on `#1E1D28`: **7.11** |
| `--muted-foreground` | `--aside` | 4.5:1 | `#5C5A72` on `#FAFAFC`: **6.37** | `#A9A7BF` on `#1E1D28`: **7.11** |
| `--muted-foreground` | `--popover` | 4.5:1 | `#5C5A72` on `#FFFFFF`: **6.64** | `#A9A7BF` on `#242330`: **6.60** |
| `--muted-foreground` | `--hover` | 4.5:1 | `#5C5A72` on `#F6F6FA`: **6.16** | `#A9A7BF` on `#24232B`: **6.64** |
| `--muted-foreground` | `--selected` | 4.5:1 | `#5C5A72` on `#EFEFF5`: **5.80** | `#A9A7BF` on `#2D2C34`: **5.89** |
| `--muted-foreground` | `--sidebar-hover` | 4.5:1 | `#5C5A72` on `#E8E7F0`: **5.42** | `#A9A7BF` on `#2C2B35`: **5.96** |
| `--muted-foreground` | `--ink-mark` | 4.5:1 | `#5C5A72` on `#FAEFA6`: **5.68** | `#A9A7BF` on `#4E4B40`: **3.73** ✗ |
| `--faint` | card | 4.5:1 | `#6F6D87` on `#FFFFFF`: **4.98** | `#8F8DA7` on `#181720`: **5.53** |
| `--faint` | ground (`--sidebar`) | 4.5:1 | `#6F6D87` on `#F4F4F8`: **4.54** | `#8F8DA7` on `#1E1D28`: **5.18** |
| `--faint` | `--popover` | 4.5:1 | `#6F6D87` on `#FFFFFF`: **4.98** | `#8F8DA7` on `#242330`: **4.81** |
| `--ring` as text | card | 4.5:1 | `#3F3B7D` on `#FFFFFF`: **9.84** | `#A5A0E6` on `#181720`: **7.42** |
| `--ring` as text | `--aside` | 4.5:1 | `#3F3B7D` on `#FAFAFC`: **9.44** | `#A5A0E6` on `#1E1D28`: **6.95** |
| `--ring` as text | `--accent-soft` | 4.5:1 | `#3F3B7D` on `#EDECF5`: **8.40** | `#A5A0E6` on `#313044`: **5.36** |
| `--event-ink` | `--accent-soft` | 4.5:1 | `#2B2A4A` on `#EDECF5`: **11.69** | `#E9E8F2` on `#313044`: **10.56** |
| `--ink-late` | card | 4.5:1 | `#B4232B` on `#FFFFFF`: **6.53** | `#FF8A8F` on `#181720`: **7.85** |
| `--ink-late` | `--aside` | 4.5:1 | `#B4232B` on `#FAFAFC`: **6.26** | `#FF8A8F` on `#1E1D28`: **7.36** |
| `--ink-late` | `--ink-late-bg` | 4.5:1 | `#B4232B` on `#FDECEC`: **5.72** | `#FF8A8F` on `#38222A`: **6.49** |
| `--toast-foreground` | `--toast` | 4.5:1 | `#FFFFFF` on `#1C1B2E`: **16.86** | `#FFFFFF` on `#2C2B3C`: **13.83** |
| `--toast-muted` | `--toast` | 4.5:1 | `#C9C7DB` on `#1C1B2E`: **10.18** | `#C9C7DB` on `#2C2B3C`: **8.35** |
| `--toast-foreground` | `--toast-2` | 4.5:1 | `#FFFFFF` on `#34324F`: **12.24** | `#FFFFFF` on `#454453`: **9.52** |
| `--primary-foreground` | `--primary` | 4.5:1 | `#FFFFFF` on `#1C1B2E`: **16.86** | `#1C1B2E` on `#E9E8F2`: **13.88** |
| white / ink | today's badge (`--ring`) | 4.5:1 | `#FFFFFF` on `#3F3B7D`: **9.84** | `#1C1B2E` on `#A5A0E6`: **7.04** |
| `--input` | card | 3:1 | `#8E8CA6` on `#FFFFFF`: **3.25** | `#6E6C86` on `#181720`: **3.51** |
| `--input` | `--aside` | 3:1 | `#8E8CA6` on `#FAFAFC`: **3.12** | `#6E6C86` on `#1E1D28`: **3.29** |
| `--input` | `--popover` | 3:1 | `#8E8CA6` on `#FFFFFF`: **3.25** | `#6E6C86` on `#242330`: **3.06** |
| `--input` | ground (`--sidebar`) | 3:1 | `#8E8CA6` on `#F4F4F8`: **2.97** ✗ | `#6E6C86` on `#1E1D28`: **3.29** |
| `--recording` | card | 3:1 | `#CD2B31` on `#FFFFFF`: **5.27** | `#FF6369` on `#181720`: **6.12** |
| `--recording-on-toast` | `--toast` | 3:1 | `#F0676D` on `#1C1B2E`: **5.51** | `#FF6369` on `#2C2B3C`: **4.77** |
| `--ink-mark-edge` | card | 3:1 | `#9C8B2E` on `#FFFFFF`: **3.42** | `#898363` on `#181720`: **4.64** |
| `--ring` | card | 3:1 | `#3F3B7D` on `#FFFFFF`: **9.84** | `#A5A0E6` on `#181720`: **7.42** |
| `--ring` | ground (`--sidebar`) | 3:1 | `#3F3B7D` on `#F4F4F8`: **8.97** | `#A5A0E6` on `#1E1D28`: **6.95** |

KI-1 puts these pairs in a test (`tests/web-console-next/src/tokens.test.ts`
reads `src/styles/globals.css`, composites, and asserts each threshold), so a
later colour change that breaks one fails CI.

### 11.2 Values the contrast check changes (KI-1)

| As #88 shipped | Problem | Now |
|---|---|---|
| `--faint` `#77758F` (its comment says 4.5:1 on white) | **4.44:1** on white, 4.05:1 on the ground | `#6F6D87`: 4.98 / 4.54 |
| `--ink-mark-edge` `#C2B24A` | 2.15:1 on white: the legend swatch and the waiting badge's ring are the key to a meaning | `#9C8B2E`: 3.42 |
| the week's "Coming up" outline `#BDBBD3` (Meetings board) | 1.87:1: the block's edge is its only shape | `--input`: 3.25 |
| the focus ring at 60% alpha, 1px offset | 3.32:1 on white, 3.19:1 on the ground: passes, narrowly | full strength, 2px offset: 9.84 / 8.97 |
| dark `--destructive-foreground` `25 25 25` | the retired Notion grey | `28 27 46` (ink) |
| `--input` on the ground (light) | 2.97:1 | kept; fields never sit on the ground |
| muted text on the dark highlighter | 3.73:1 | text on the highlighter is always ink |

### 11.3 Beyond contrast

- **Colour never alone:** highlighted sentences are also weight 500 and
  carry a visually hidden "New since you last looked:"; week blocks carry
  their status as text; "Late", "Recording", "Needs notes" are words; the
  sidebar's current row is weight 700 and `aria-current`; the recording dot
  always sits beside the word "Recording" or a running time.
- **Targets:** 44×44 for everything interactive on touch and under 768px
  (sidebar rows are 44px on touch since #88; table checkboxes get a 44px cell
  hit area; the phone's New note capsule is 44×36 inside a 44px bar).
- **Focus:** visible on every control (§2.4), never removed; dialogs trap
  focus and return it; the composer's text area and Find's field are focused
  on open.
- **Names and roles:** the sidebar is the `nav aria-label="Workspace"`
  landmark and the card is `main`; icon-only buttons are labelled ("New
  note", "Previous week", "Add to favorites", "More for this page");
  meaningful glyphs are `role="img"` with a label, others `aria-hidden`; week
  blocks are buttons with `aria-pressed`; kind filters are radio groups or
  `aria-pressed` groups as drawn; switches `role="switch"`; the live
  transcript `aria-live="polite"` announcing finished lines only; toasts and
  "Moved to tomorrow" `role="status"`.
- **Motion:** §2.4; the level bars stop under reduced motion.
- **Zoom and reflow:** at 320px CSS width nothing scrolls sideways except the
  week grid and the All pages table, which scroll inside themselves.

## 12. Migrating without mixing looks

The rule: **at every merge, each screen shows one palette and one type
family.** #88 already holds it: colours and type changed for every screen at
once. What remains is geometry (sizes, radii, layouts), which may lag a
screen's board until that screen's task, and must never be half done on one
screen.

1. **KI-1, the palette finished.** The last literals onto tokens (with the
   literal test), the new tokens of §2.1, the §11.2 value fixes, the
   full-strength ring, the contrast test, the sidebar's current row at 700,
   the favicon and PWA icons in ink, `theme-color` from the ground.
2. **KI-2, the card.** The content becomes the card on the ground; the frame
   top bar moves into it; the phone top bar gains New note.
3. **KI-3 to KI-12, screen by screen**, each one PR that takes a screen
   wholly to its board or to §8: Home and New note, Find, All pages,
   Meetings, the meeting page, Sign in; then the editor, Settings, the small
   surfaces, the desktop and phone windows.
4. **KI-13, KI-14:** the audit and the close-out; `ui-brief.md` drops its
   "until keeper-ink finishes" paragraph in KI-14.

Rejected: KP-11's per-screen `.ink` scope (#88 already replaced it with
global tokens, for the reason it had to: the sidebar, menus, dialogs and
toasts are shared by every screen) and one PR for all the layouts (thousands
of lines nobody can review).

## 13. Out of scope

- The icon rail, the pages panel and a phone tab bar (owner's decision,
  2026-12-19).
- The landing page's palette (KI-C).
- New data the boards imply: recent pages' section, content-based composer
  suggestions, search snippets (KS1), calendar moves, Enhance undo (KC2).
  Each is cut or named in §7.
- Databases, public pages, comments, inbox screens: built by their epics to
  §8.9.
- A native (non-web) phone UI: the phone app is the hosted app (KG-D).
