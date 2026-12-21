# keeper-ink — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **OPEN** (the owner's call; says who decides).

## KI-A — Does the rail replace the page tree entirely? (OPEN, the owner)

The canvas never draws the sidebar; it draws a page tree beside Pages and the
meeting page only (the Pages and Meeting boards), and none on Home or
Meetings. design.md §6.2 keeps the tree in that panel, toggled with `cmd-\`,
because nesting and drag-to-nest have no other home. The owner may instead
want the tree gone (All pages and breadcrumbs only), or on every screen. Also
asked here: the UI word "Favorites" becomes **Pinned** (the boards' word);
the API keeps "favorites". Until answered, KI-4 builds §6.2.

## KI-B — Board lines the taste rule cuts (OPEN, the owner)

The owner's standing rule is no helper paragraphs and no sub-lines that
explain a screen; the approved boards contain several. design.md cuts: All
pages' "Everything you can open in Northwind", the composer switch's "You see
where a note goes before it is saved.", the meeting page's footnote about
time links, and the transcript's "Following the latest…". It keeps: Home's
legend ("Highlighted is new since you last looked. Updated 2 minutes ago.",
because colour needs a key), Find's key hints (desktop only), and sign-in's
"Enter your email and we'll send a six-digit code. No password to remember."
plus its foot line (the only places the app says there is no password and that
signing in makes an account). The owner decides whether to keep or cut each.

## KI-C — The landing page's palette (OPEN, the owner)

`/` keeps the `.mz` lilac and electric-indigo palette (`#4B3BF5`), which the
canvas does not use. After KI-10, the landing page is the only screen not in
the ink palette, and it links straight into a sign-in that is. Moving it is a
separate piece of work (it is marketing, not the app); the owner decides
whether and when.

## KI-D — Red for the final delete (OPEN, the owner)

The canvas says red only for recording and late. design.md §5.1 allows one
more use: the confirming button of an irreversible delete, as `--late` text
on `--late-soft` (never a red fill). The alternative is no red at all, with
the words alone carrying the warning.

## KI-E — The mark on the rail in accent (OPEN, the owner)

The rail's mark is drawn in the accent `#3F3B7D` (board), while sign-in, the
favicon and the PWA icon have been ink (`#37352F` today). design.md §4 makes
the favicon and app icons accent too, so the app's icon matches the mark the
member sees inside. The owner may prefer ink icons (the mark as text colour)
and accent only on the rail.

## KI-F — Contrast forced value changes (RESOLVED)

Computed in design.md §11.1–§11.2. `--faint` `#77758F` measured 4.44:1 on
white (KP-11's comment said 4.5:1) and becomes `#6F6D87`; the highlighter
legend's edge `#C2B24A` (2.15:1) becomes `#9C8B2E`; the week's "Coming up"
outline `#BDBBD3` (1.87:1) becomes `--input`; the focus ring goes from 60%
alpha to full strength. Muted text never sits on the dark highlighter and
fields never on the ground. The test in KI-2 keeps these true.

## KI-G — Data the boards show that the API does not serve (RESOLVED: cut or client-side)

- "Highlighted is new since you last looked": served in part (the brief),
  completed client-side (KI-5, `lib/seen-brief.ts` in `localStorage`, wiped at
  sign-out). Two devices each keep their own "last looked". ACCEPTED.
- Recent pages' section name: cut (recents carry no top-level page).
- Composer reasons from page content: cut (suggestions read titles).
- Find's text snippets and "Decided:" lines: cut until keeper-sharing KS1.
- "Moved from Thursday": cut.
- "Decided last time" for any meeting but the day's next: omitted.
- Enhance's Undo: cut until keeper-collab KC2 (version history).
- The Enhanced / My notes tabs: cut on desktop (one document).

## KI-H — One palette flip touches every screen at once (RISK)

KI-2 changes every screen in one merge. A component with a hard-coded colour
that KI-1 missed would show the old grey or blue beside the new ink.
Mitigation: KI-1's literal test (it fails on any colour literal outside
`src/styles/`), KI-2's signed-in pass of every route on stage in both themes
before merge, and a revert of KI-2 alone restores the old look (KI-1 changes
no value).

## KI-I — BlockNote and Mantine resist restyling (RISK)

The editor's menus are Mantine 8.3 components (React 19 RC pin; keeper-core
"The editor runs BlockNote 0.57 with Mantine 8.3"). Their colours come from
Mantine's CSS variables and BlockNote's theme object, not from our tokens.
Mitigation: `page-editor.tsx` passes BlockNote only `"light"` or `"dark"`
today; KI-1 gives it a theme object built from CSS variables; KI-11 overrides the Mantine variables under the
editor's root only, and checks the slash menu, formatting toolbar, link
popover, side menu and table handles in both themes.

## KI-J — Familjen Grotesk's weight and metrics (RISK)

One variable font for all UI text adds a font file to first paint and
changes line heights everywhere at once. Mitigation: self-hosted through
`@fontsource-variable/familjen-grotesk` (already bundled), `font-display:
swap`, preloaded in `app/layout.tsx`, latin subset; the service worker
precaches it (KN-2) so offline first paint keeps it. KI-2 checks the editor's
caret and block handles still line up with the new line heights.

## KI-K — Navigation change surprises members (ACCEPTED)

Everyone loses the sidebar in one merge (KI-3). The rail is labelled, the
account menu holds what the sidebar's foot held, and design.md §6.5 maps every
old place to its new one. No in-app announcement (the owner's taste: no
helper copy).

## KI-L — The pages panel and the card at 720–1100px (RISK)

Rail (84) + panel (228) + card leaves under 400px for the card at 720px.
Mitigation: the panel starts hidden below 1100px and opens over the card
(§6.2); KI-4 checks 768, 1024 and 1280 widths.
