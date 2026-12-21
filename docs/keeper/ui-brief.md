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

**Until keeper-ink finishes**, screens it has not migrated keep the old
tokens. Never half-convert a screen: a task that touches a screen keeper-ink
has not reached keeps that screen's current look whole, or takes the whole
screen to this language. Colours and type change for the whole app at once
(KI-2), never for part of a screen.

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

| Role | Light | Dark |
|---|---|---|
| Ground (behind the card; the rail) | `#F4F4F8` | `#121120` |
| Card (the work; dialogs; phone screens) | `#FFFFFF`, 1px `#DEDDE8`, radius 26 | `#1B1A2B`, `rgba(255,255,255,.12)` |
| Aside (side panels in the card) | `#FAFAFC` | `#1F1E30` |
| Hairline | `#EAE9F1` | `rgba(255,255,255,.09)` |
| Ink (text, primary buttons, pills) | `#1C1B2E` | `#E9E8F2` (pills `#2B2A4A`) |
| Ink 2 (action labels) | `#474560` | `#C9C7DB` |
| Muted (dates, places, headers) | `#5C5A72` | `#A9A7BF` |
| Faint (placeholders, empty states) | `#6F6D87` | `#8F8DA7` |
| Field outline | `#8E8CA6` | `#6E6C86` |
| Hover / selected | `#F6F6FA` / `#EFEFF5` | `rgba(255,255,255,.05)` / `.09` |
| Accent (focus, links in text, today, time chips, the mark) | `#3F3B7D`, soft `#EDECF5` | `#A5A0E6`, soft `rgba(165,160,230,.18)` |
| Highlighter (new, suggested, needs notes) | `#FAEFA6`, edge `#9C8B2E` | `rgba(250,239,166,.24)` |
| Recording, late | dot `#CD2B31`, text `#B4232B` on `#FDECEC` | `#FF6369`, `#FF8A8F` |

Rules: buttons are ink, not accent. Red is only for recording and late (and
the text of the final button of an irreversible delete). Yellow is only the
highlighter, and text on it is always ink. Colour is never the only cue: every
status is also a word, every highlight also weight 500 and a hidden label.
Use the token names (`globals.css`), never a literal colour in a component.

## Type

Familjen Grotesk, 400/500/600/700; mono only in code. Screen title 50px 700
(phone 34); page title 42px 700 (phone 28); greeting 34px; section heading
20px 700; lead 19px/1.55; page body 17px/1.6; row title 16px 600; UI 15px;
secondary 14px; labels 13px 600; rail and tab labels 12px 600. Titles −0.02
to −0.025em. Times and counts tabular.

## The frame

- **Rail** (≥720px), 84px on the ground: the mark (34px, accent, to Home), a
  44px ink circle plus (New note), Home, Meetings, Pages, Find (68px items,
  22px icon over a 12px label; current = white fill, hairline ring, weight
  700, `aria-current`), and the account circle at the bottom (menu:
  workspaces, Create workspace, Settings, Invite members for admins, Install
  app, Log out).
- **Card**: everything a screen draws, on white, radius 26, 10px from the
  window's edges. Pages and meetings have a 56px bar in the card: breadcrumb,
  save state, Pin, More.
- **Pages panel**, 228px beside Pages and pages only: workspace switcher,
  All pages, Pinned, the tree (34px rows), Trash. `cmd-\` toggles it.
- **Phones (<720px)**: no ground; a bottom tab bar (Home, Meetings, a centre
  New note capsule, Pages, Find) above the safe area; the account circle in
  each screen's header; dialogs are full-screen sheets.
- Shortcuts: `cmd-K` Find, `cmd-\` pages panel, `cmd-,` Settings.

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
- **Pills**: the recording bar, the selection toolbar and toasts are ink pills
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
- Targets 44×44 on touch and under 720px.
- Real buttons and links; every icon-only button labelled; `nav` landmarks for
  the rail and tab bar; `aria-current` on the current place; live regions for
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
