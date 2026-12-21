# Memorize — UI language (binding for every UI task)

**Status, 2026-12-17.** The grey Notion-style brief this file used to hold
(text `#37352F`, sidebar `#F7F7F5`, accent `#2F6FEB`, the system font, a 240px
sidebar) is **retired** as of the owner's approval of the design canvas
"Memorize, the app in its own colours" on 2026-12-17. This is the language
now. The epic that moves the app to it is
[`keeper-ink`](../../specs/epics/keeper-ink/) (KI); its
[`design.md`](../../specs/epics/keeper-ink/design.md) has the screen-by-screen
detail, the computed contrast and the reasons, and its
[`design/`](../../specs/epics/keeper-ink/design/) folder holds the boards.

The palette and type are already the whole app's (keeper-core KP-12, #88).
**Until keeper-ink finishes**, screens it has not laid out keep their current
layout. Never half-convert a screen: a task that touches a screen keeper-ink
has not reached keeps that screen's current layout whole, or takes the whole
screen to this language in one change.

The repository and its packages still say "keeper"; everything a member sees
says Memorize.

## Taste (the owner's)

- Calm. One title per screen, no helper paragraphs, no sub-lines that explain
  a screen, no decorative chips or badges, no marketing copy in the app. A
  secondary line is allowed only when it is data (a date, a place, a time).
- One line per row. Flat surfaces; shadows only on what floats.
- Copy: sentence case, short verbs ("Email me a code", "Open the notepad",
  "Move to trash"), digits for numbers, no exclamation marks, no emoji in UI
  copy (page icons are the member's own).

## Colour

The tokens are in `apps/web-console-next/src/styles/globals.css`; use their
names, never a literal colour in a component.

| Role | Token | Light | Dark |
|---|---|---|---|
| Ground (the sidebar, behind the card) | `--sidebar` | `#F4F4F8` | `#1E1D28` |
| Card (the work, dialogs, phone screens) | `--card`, `--background` | `#FFFFFF`, 1px `--sidebar-edge` `#DEDDEA`, radius 26 | `#181720` |
| Aside (side panels in the card) | `--aside` | `#FAFAFC` | `#1E1D28` |
| Hairline | `--border` | `#EAE9F1` | `rgba(255,255,255,.09)` |
| Ink (text, primary buttons) | `--foreground`, `--primary` | `#1C1B2E` | `#E9E8F2` |
| Ink 2 (action labels) | `--ink-2` | `#474560` | `#C9C7DB` |
| Muted (dates, places, headers) | `--muted-foreground` | `#5C5A72` | `#A9A7BF` |
| Faint (placeholders, empty states) | `--faint` | `#6F6D87` | `#8F8DA7` |
| Field outline | `--input` | `#8E8CA6` | `#6E6C86` |
| Hover / selected | `--hover` / `--selected` | `#F6F6FA` / `#EFEFF5` | `rgba(255,255,255,.05)` / `.09` |
| Toast, recording bar, selection toolbar | `--toast` | `#1C1B2E` | `#2C2B3C` |
| Accent (focus, links in a sentence, today, time chips) | `--ring`, `--accent-soft` | `#3F3B7D`, `#EDECF5` | `#A5A0E6`, `rgba(165,160,230,.18)` |
| Highlighter (new, suggested, needs notes) | `--ink-mark`, `--ink-mark-edge` | `#FAEFA6`, `#9C8B2E` | `rgba(250,239,166,.24)`, `.5` |
| Recording, late | `--recording`, `--ink-late`, `--ink-late-bg` | `#CD2B31`; `#B4232B` on `#FDECEC` | `#FF6369`; `#FF8A8F` |

Rules: buttons are ink, not accent. Red is only for recording and late (and
the text of the final button of an irreversible delete). Yellow is only the
highlighter, and text on it is always ink. Colour is never the only cue: every
status is also a word, every highlight also weight 500 and a hidden label.

## Type

Familjen Grotesk (loaded once, since #88), 400/500/600/700; mono only in code. Screen title 50px 700
(phone 34); page title 42px 700 (phone 28); greeting 34px; section heading
20px 700; lead 19px/1.55; page body 17px/1.6; row title 16px 600; UI 15px;
sidebar rows 14px 600; secondary 14px; labels 13px 600. Titles −0.02
to −0.025em. Times and counts tabular.

## The frame

- **The sidebar stays** (owner, 2026-12-19; not the canvas's icon rail), as
  #88 restyled it: 240px on the ground; the workspace switcher; New note as an
  ink pill; Search, Home, New meeting, Meetings; Favorites and the page tree;
  Trash; Settings, Invite members. Rows 34px, 10px corners, 14px 600 muted;
  the current row a white card with a hairline ring, ink, weight 700 and
  `aria-current`. The waiting-for-notes count is in the highlighter.
  Collapses with `cmd-\`.
- **The card**: everything a screen draws, on white, radius 26, a 1px
  `--sidebar-edge` outline, 10px from the window's edges, beside the sidebar.
  Pages and meetings have a 56px bar in the card: breadcrumb, save state,
  favourite star, More.
- The canvas's boards draw a rail; build each board's card to the right of
  the sidebar instead (keeper-ink design.md §6.3).
- **Phones (<768px)**: no card; the drawer stays; the top bar has ☰ on the
  left and an ink New note button on the right; dialogs are full-screen
  sheets.
- Shortcuts: `cmd-K` Search, `cmd-\` the sidebar, `cmd-,` Settings.

## Parts

- **Rows**: one line (plus at most one line of data), 44–52px, radius 12,
  hover fill; the whole row is the link; extra actions appear on hover and
  are always reachable by keyboard and on touch.
- **Buttons**: primary = ink fill, white 700 text, 44px, fully rounded (48–52px
  on phones and sign-in); secondary = card fill with a 1.5px `#DEDDE8` ring;
  quiet = no fill, muted 600, hover fill, radius 9; icon buttons 40px (44 on
  touch). One primary per screen or dialog.
- **Fields**: 44px, radius 12, 1.5px outline, labelled (visibly on forms,
  hidden where the board shows only a placeholder); focus = accent border and
  a 3px soft-accent halo. Fields sit on the card or aside, never the ground.
- **Choices**: switch 46×28 (ink when on); checkbox 26/18/16px with a 1.5px
  outline, ink when checked; radio 22px; segmented control on a `#EFEFF5`
  track, chosen segment white with a slight lift.
- **Status words**: Late, Recording, Live, Needs notes, Suggested; 13px,
  as design.md §3.5 draws them. No counts on navigation.
- **Toasts**: the recording bar, the selection toolbar and toasts are ink pills
  (radius 18–22, one line, at most two buttons), bottom-centre, `role="status"`
  for toasts.
- **Dialogs**: radius 22, 64–96px from the top, ink overlay at 38%, a one-line
  header with the title (15px muted) and "Close"; menus and popovers radius
  14 with 40px rows.
- **Empty**: one faint line and at most one button. **Loading**: skeletons
  shaped like the rows, no spinners except inside a working button.
  **Error**: one line saying what failed and "Try again".

## Accessibility

- Text 4.5:1 and outlines, rings and meaningful graphics 3:1 against what
  they sit on, in both themes; design.md §11.1 lists every pair and a test
  holds them.
- Focus: a 2px solid accent outline with a 2px offset on every control, never
  removed; dialogs trap focus and return it.
- Targets 44×44 on touch and under 768px.
- Real buttons and links; every icon-only button labelled; `nav` landmarks for
  the sidebar and `main` for the card; `aria-current` on the current place; live regions for
  toasts and the live transcript.
- `prefers-reduced-motion` stops every animation. Works at 375px and at 400%
  zoom.

## Hard rules

- The deploy smoke greps `/` for `<meta name="application-name"
  content="Memorize">`; keep it.
- Keep `@saas/sdk`, the session plumbing (`src/lib/session.tsx`), TanStack
  Query and the app-config detection; restyle `components/ui`, do not
  replace it.
- Logic a screen adds goes in a plain `.ts` module with a test in
  `tests/web-console-next` (no DOM there).
- Check every screen you change on stage, signed in, in light and dark, at
  desktop width and at 375px, and say what you saw in the PR.
