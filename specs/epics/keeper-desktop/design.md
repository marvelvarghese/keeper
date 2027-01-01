# keeper-desktop — design

From the design the owner approved on 2027-01-01. Where the code departs from
it, `IMPLEMENTATION-STATUS.md` says so.

## The one idea
One page, and one card beside it. Everything that today opens in a panel of its own opens in that second card: a page, a database row, Ask, comments, history, a transcript. Never a third card. Esc closes it.

## Where it goes
- The website from 768 px up, and so the desktop app too, which is a Tauri window on the website. One build for Mac, Windows, Linux and browsers.
- The phone layout under 768 px stays as it is.

## Look
Same values as the phones and globals.css: bg #FFFFFF / #181720, side #F4F4F8 / #22212C (dark is a step lighter than today's #1E1D28, so the cards stand out), ink #1C1B2E / #E9E8F2, highlighter #FAEFA6 / #5A5638, red only for recording, late and destructive. Yellow only for new, suggested, waiting for notes, and the line you were brought to.
- Letters: Familjen Grotesk for titles and headings. Everything else in the system's own font (the website sets Familjen everywhere before KL-3). Sizes: page title 42, headings 30 / 25 / 19, text 17 with line height 1.65, interface 15, nothing under 13.
- Cards: corner 16, 8 from the window's edge and from each other, a 1 px edge. Today: corner 26, 10 apart. Menus and popovers: corner 14. Dialogs: 20.
- Pointer targets at least 24 by 24, most 32 and up. On a touch screen keep today's 44.

## The frame
| Window | Menu | Second card |
|---|---|---|
| 1240 and wider | 264, stays | 42% of the rest, drag from 340 until the page has 360 left |
| 900 to 1239 | 264; steps aside while a second card is open | 46% of the rest |
| 768 to 899 | hidden | slides over the page, up to 440 wide |

- Hidden menu: the button at the top left, Cmd+\, or the pointer at the window's left edge. From the edge it lies over the page and leaves with the pointer.
- The split: drag, double-click for the usual width, arrow keys when focused. Remember it on this computer.
- A plain click opens in the card you clicked in. Cmd or Ctrl click opens in the other one. Each card has its own Back. "Make this the main page" moves the second card to the first.
- Comments, history and a transcript belong to the page: they close when the main page changes. A page, a row and Ask stay.
- Address: the main page as today. The second card as a query value, so a reload and a shared link bring both back.
- Mac: no title bar; the three buttons sit in the menu, or in the page's top bar when the menu is hidden (Tauri `titleBarStyle: Overlay`, `hiddenTitle`, a drag region on both bars). Windows: our own 34 px strip with the system's three buttons. Linux: keep the system's bar.

## Places
1. **Menu.** Workspace; Search; one row with Home, Meetings, Ask; Inbox; All pages; Favorites; the page tree. At the foot: you (Settings) and New page. Point at a page: open beside, more. A dark line with the time shows while something records elsewhere.
2. **Home.** Date, greeting, the box, one or two sentences on today, to do, today's meetings with a line for now, four recent pages as small sheets.
3. **The box.** Write or Ask, the same as on the phones. Writing suggests the page to save to. On other screens it waits as a small button at the foot and opens over the page. It steps away while you read down.
4. **All pages.** Filter as you type, All / Pages / Meetings / Mine, sort by any column, select several to favorite, move or trash. Trash in the top bar.
5. **A page.** Cover, icon, title, blocks. Heading lines at the right edge; point at them for the names. A handle at the left of each line: add below, drag to move, click for its menu. Select words: bold, italic, strikethrough, highlight, code, comment, ask. Type / for blocks.
6. **Search.** Results left, the page they are in right, scrolled to the match. Enter opens, Cmd+Enter opens beside. Last line: ask the same words.
7. **Ask.** As a place, or beside the page. Sources name the page and the heading; they open in the other card, at the line.
8. **Meetings.** The week. A meeting opens beside it. One yellow line for each recording that waits for notes.
9. **A meeting.** Your notes in the page, the words as they come beside it, one dark bar at the foot. When a call starts the desktop app offers to record, once, at the top right.
10. **Database.** Board, Table, List, Calendar in this design; the other views in the same frame. Rows open beside, with the arrows to step through them.
11. **Inbox.** Each item opens its page beside, at the line.
12. **Settings.** A dialog, the same sections as today, and one new one, This computer.

## Keys
Cmd+K search, Cmd+J ask, Cmd+Shift+K quick note, Cmd+\ menu, Cmd+, settings (all as today). New: Cmd click beside, Esc closes the top thing first, Cmd+[ back.
Check before building: some browsers keep Ctrl+J and Ctrl+Shift+K for themselves.

## Movements
Second card: in from 40 px in 0.32 s. Menu: 0.34 s. Popovers: 0.14 s. A moved card travels to its column in 0.38 s. The highlighter sweep is the phones' own. Reduce motion: none of these, and the line is simply yellow.
