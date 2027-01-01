# keeper-desktop (KL) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KL1 — two cards | KL-1 and KL-2 | #300, #301 |
| KL2 — the menu and Home | not started | |
| KL3 — finding and meetings | not started | |
| KL4 — the desktop window | not started | |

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
