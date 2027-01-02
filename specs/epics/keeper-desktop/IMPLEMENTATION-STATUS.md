# keeper-desktop (KL) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KL1 — two cards | KL-1 and KL-2 | #300, #301 |
| KL2 — the menu and Home | KL-3, KL-7 | #302, #312 |
| KL3 — finding and meetings | KL-4 and KL-5 | #303, #304 |
| KL4 — the desktop window | KL-6, in the code; in the app with its next release | #305 |

## KL-1 as built

- **What is beside the page** is one value, `Beside` in `lib/beside.ts`: a page
  with its own trail, Ask, or a panel of the main page. The rules are plain
  functions with tests; `components/app/use-second-card.ts` holds it and keeps
  the page in the address as `?beside=`.
- **A page in the second card** (`components/app/beside-page.tsx`) is the same
  `PageScreen`. Its links and pushes go to the card's own router, so a new
  screen needs nothing for it. Inside it, read the path with `usePathname()`,
  never `window.location`; a place in the page with `usePlaceHash()`.
- **A side panel of a page** calls `useSidePanel(open, close)` and draws itself
  in the slot it returns: the second card, or, for a page already in it, over
  that page. On a phone the slot has no box of its own, and the panel's own
  `max-md:fixed` covers the screen as before.
- **A scroller of a page** is marked `data-page-scroll`; there are two now, and
  one `main`.
- **A transcript that opens by itself** (a recording starts, notes are ready)
  does not take the card from a page or Ask.
- **Departures:** a link to a page inside a page's text opens in its card; it
  used to open a browser tab. Copy link copies the page's address alone. A page
  beside goes away when the window gets narrower than 768px, and is back when
  it is wider.
- **Not tested:** a real Mac or Windows computer, a screen reader.

## KL-2 as built

- A row opens as its own page (`PageScreen`) in the second card; the row peek
  is gone, and with it a second, smaller row screen. A row now has comments,
  history and sharing where it opens.
- A view on the main card says the order of its rows (`lib/row-order.ts`), and
  the card's arrows step through it. A calendar, a timeline, a gallery and a
  chart ask for rows of their own and say no order yet, so there are no arrows.
- Rows of a database inside a page open beside it too; before, they left the page.
- A rename, a new icon and the trash reach the lists of rows at once
  (`patchRowLists`), since both are on screen.
- `?peek=` in a link still works, and becomes `?beside=`.

## KL-3 as built

- **The menu** (`components/app/sidebar.tsx`, `lib/nav.ts`): Search, the three
  places in a row, Inbox, All pages, Favorites, Latest meetings, the page
  trees. At the foot, the person (Settings) and New page. New meeting is on the
  Latest meetings label, Invite members in the workspace's menu. A phone's side
  menu has what it had.
- **The box** (`components/capture/write-box.tsx`) and the New note dialog share
  `use-composer.ts`. Any page but the suggested one is picked in the dialog,
  which takes the words over.
- **Recent pages as sheets** (`components/home/home-sheets.tsx`) read the first
  lines from the page's document (`lib/page-sketch.ts`, no editor). That is not
  a visit, so the order of recent pages does not change by looking at Home.
- **Letters:** `--font-sans` is the system's from 768px up, `--font-display` is
  Familjen Grotesk, on `h1` to `h3`, `.page-title` and a page's headings.
- **Departures:** Ask opens beside the screen, not as a screen of its own. No
  line for a recording elsewhere: a recording ends when its page is left. Menus,
  tables and dialogs keep 14px; the menu's rows are 15 and a page's words 17.

## KL-4 as built

- **Search** (`components/app/search-dialog.tsx`, `search-preview.tsx`,
  `lib/search-preview.ts`): from 1024px up, the chosen result's page is beside
  the results as plain lines, at the block the server named or the line with the
  most of the words. Cmd or Ctrl+Enter opens it beside. The last row asks the
  same words; it waits for the first results, so a quick Enter never asks.
- **All pages:** the server still orders by title and last edit. For any other
  order, and while words are typed in the filter, the rest of the rows are
  fetched (at most twenty answers) and ordered on the device. Several pages move
  into a page found by name; Undo puts each back in the list it came from, at
  its end.
- **Ask's sources** name the heading, read from the page's document.

## KL-5 as built

- **The week** (`components/meetings/meetings-screen.tsx`) has the width of the
  page: the column at its right is gone from 768px up. A meeting with a page
  opens it in the second card. An event without one is a side panel there, with
  what the column had. Nothing is chosen by itself. A phone is unchanged.
- **Recording beside notes** came with KL-1: the words open in the second card
  when a recording starts, and the bar stays at the foot of the page.

## KL-6 as built

- **macOS:** the main window has no title bar (`TitleBarStyle::Overlay`,
  `hidden_title`). The marker says `titleBar: 'overlay'`, and only then does the
  website leave room for the three buttons: a strip at the top of the menu, or
  76px of the top bar while the menu is away. Both move the window, and so does
  the top of a screen without a menu. An older app and a browser see no change.
- **Departure:** Windows keeps the system's title bar. With our own buttons a
  page that did not load would leave a window nobody can close or move.
- **Not in anybody's app yet.** It comes with the next desktop release, which is
  the owner's to make. Not seen on a Mac.

## KL-7 as built

- The owner asked for pinned pages at the top of Home (2027-01-02). A pinned
  page is a favorite: one list, the one the side menu has, and no second mark
  to keep. KP-10 had taken them off Home; they are back as one line of names.
- Twelve at most, under the box to write in. At a phone's size the line is
  pushed sideways. Nothing is there while there are no favorites.
- The two native apps are not changed.
