# keeper-desktop — implementation plan

Each task is one pull request, as `docs/keeper/STATE.md` §5 describes, with its
contract in `tasks/`.

## KL1 — two cards

**Done when**
- a page opens beside another from any link (Cmd or Ctrl click) and from a
  page's menu in the side menu; both are edited at once
- the width between them is dragged and remembered on the computer
- Ask, comments, history, a transcript and a row open in that card
- under 1240px the side menu steps aside for the second card, under 900px the
  second card lies over the page, and under 768px nothing changed

**Tasks**
- KL-1: This spec, the second card, and the page, Ask, comments, history and transcript in it.
- KL-2: A row of a database in the second card, with the arrows to step through the view.

## KL2 — the menu and Home

**Tasks**
- KL-3: The menu's order, the typography and Home.
- KL-7: The favorites first on Home.

## KL3 — finding and meetings

**Tasks**
- KL-4: Search with a preview, and All pages.
- KL-5: The week with a meeting beside it, and recording beside notes.

## KL4 — the desktop window

**Tasks**
- KL-6: The desktop app's window without a title bar. Ships with its next release, which is the owner's.
