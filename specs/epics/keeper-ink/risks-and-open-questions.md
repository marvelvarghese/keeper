# keeper-ink — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **OPEN** (the owner's call; says who decides).

## KI-A — The rail or the sidebar (RESOLVED, the owner, 2026-12-19)

Every board draws an icon rail, and the Pages and Meeting boards a page-tree
column beside it. The owner kept the sidebar's layout, page tree included, and
did not want the rail; #88 (KP-12) restyled the sidebar to the rail's look
instead. design.md §6 places each drawn screen's card beside the sidebar, and
keeps the phone drawer (§6.4) with a New note button in the phone top bar.
The boards' word "Pinned" / "Pin" for favourites is adopted only if the owner
asks; until then the app says Favorites.

## KI-B — Board lines the taste rule cuts (OPEN, the owner)

The owner's standing rule is no helper paragraphs and no sub-lines that
explain a screen; the approved boards contain several. design.md cuts: All
pages' "Everything you can open in Northwind", the composer switch's "You see
where a note goes before it is saved.", the meeting page's footnote about
time links, and the transcript's "Following the latest…". It keeps: Home's
legend ("Highlighted is new since you last looked. Updated 2 minutes ago.",
because colour needs a key), Find's key hints (desktop only), and sign-in's
"Enter your email and we'll send a six-digit code. No password to remember."
plus its foot line. The owner decides whether to keep or cut each.

## KI-C — The landing page's palette (OPEN, the owner)

`/` keeps the `.mz` lilac and electric-indigo palette (`#4B3BF5`). After KI-8
moves sign-in off `.mz`, the landing page is the only screen not in the ink
palette. Moving it is marketing work outside this epic; the owner decides
whether and when.

## KI-D — Red for the final delete (OPEN, the owner)

The canvas says red only for recording and late; #88's comment adds
"destructive". design.md §5.1 narrows that to the confirming button of an
irreversible delete, as `--ink-late` text on `--ink-late-bg`, never a red
fill. The alternative is no red at all, the words alone carrying the warning.

## KI-E — The app icon in ink, not accent (OPEN, the owner)

The boards colour the mark accent `#3F3B7D`, but only on the rail, which is
not built. design.md §4 makes the favicon and PWA icons ink `#1C1B2E`
(replacing the retired `#37352F`). The owner may prefer the accent.

## KI-F — The dark card is darker than the dark ground (OPEN, the owner)

#88's dark set puts the card at `#181720` and the sidebar (the ground) at
`#1E1D28`, so in dark mode the card reads as a recess rather than a sheet on
paper. Every text pair still meets AA (design.md §11.1). The alternative
swaps them (ground `#181720`, card `#1E1D28`). KI-2 builds the card on #88's
values unless the owner says otherwise.

## KI-G — Contrast forced value changes (RESOLVED)

Computed in design.md §11.1–§11.2. `--faint` `#77758F` measured 4.44:1 on
white (#88's comment says 4.5:1) and becomes `#6F6D87`; `--ink-mark-edge`
`#C2B24A` (2.15:1) becomes `#9C8B2E`; the week's "Coming up" outline
`#BDBBD3` (1.87:1) becomes `--input`; the focus ring goes from 60% (3.32:1,
passing narrowly) to full strength; dark `--destructive-foreground` leaves the
old grey. Muted text never sits on the dark highlighter and fields never on
the light ground. KI-1's contrast test keeps these true.

## KI-H — Data the boards show that the API does not serve (RESOLVED: cut or client-side)

- "Highlighted is new since you last looked": served in part (the brief),
  completed client-side (KI-3, `lib/seen-brief.ts` in `localStorage`, wiped at
  sign-out). Two devices each keep their own "last looked". ACCEPTED.
- Recent pages' section name: cut (recents carry no top-level page).
- Composer reasons from page content: cut (suggestions read titles).
- Find's text snippets and "Decided:" lines: cut until keeper-sharing KS1.
- "Moved from Thursday": cut.
- "Decided last time" for any meeting but the day's next: omitted.
- Enhance's Undo: cut until keeper-collab KC2 (version history).
- The Enhanced / My notes tabs: cut on desktop (one document).

## KI-I — Literals #88 left behind (RISK)

#88 changed token values; a component with a hard-coded colour still shows
the old grey or blue (the editor's CSS, the favicon, `theme-color`, covers).
Mitigation: KI-1's literal test fails on any colour literal outside
`src/styles/` and an allow-list, and KI-1 checks the editor, covers and code
blocks on stage in both themes.

## KI-J — BlockNote and Mantine resist restyling (RISK)

The editor's menus are Mantine 8.3 components (React 19 RC pin). Their
colours come from Mantine's CSS variables and BlockNote's theme, not from our
tokens; `page-editor.tsx` passes BlockNote only `"light"` or `"dark"`.
Mitigation: KI-1 gives BlockNote a theme object built from CSS variables;
KI-9 overrides the Mantine variables under the editor's root only, and checks
the slash menu, formatting toolbar, link popover, side menu and table handles
in both themes.

## KI-K — The card at narrow desktop widths (RISK)

The sidebar (240) plus the card's 10px margins leave about 500px for the card
at 768px; boards drawn at 1440px (Meetings' week and aside, the meeting page's
transcript aside) will not fit. Mitigation: each screen task states its
breakpoints (the week scrolls inside itself, the asides drop below the main
column under 1100px) and checks 768, 1024 and 1280.
