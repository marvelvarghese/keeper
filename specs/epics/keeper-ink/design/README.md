# The canvas's boards, as reference files

The owner approved the Claude Design canvas "Keeper app modernization"
(subtitled "Memorize, the app in its own colours") on 2026-12-17. It opens
only for the owner, so its boards are copied here, verbatim, for anyone
building keeper-ink. They are pictures, not code to ship: the spec is
[`../design.md`](../design.md), which says where it departs from them and why.

| File | Board | Size | Spec |
|---|---|---|---|
| `home.html` | Home | 1440 × 1120 | design.md §7.1 |
| `new-note.html` | New note, from the plus button | 1440 × 900 | §7.2 |
| `find.html` | Quick find | 1440 × 900 | §7.3 |
| `all-pages.html` | All pages | 1440 × 1000 | §7.4 |
| `meetings.html` | Meetings, the week | 1440 × 1000 | §7.5 |
| `meeting.html` | Meeting page, recording | 1440 × 1000 | §7.6 |
| `sign-in.html` | Sign in | 1440 × 900 | §7.7 |
| `phone-home.html` | Phone, Home | 390 × 844 | §7.1, §9 |
| `phone-recording.html` | Phone, recording | 390 × 844 | §7.6, §9 |
| `phone-new-note.html` | Phone, new note | 390 × 844 | §7.2, §9 |
| `canvas.json` | the canvas's layout and titles | | |

Each file is the board's source with one change: the canvas runtime's
`<script src="./support.js">` line is removed. The boards use the canvas's
template language (`<x-dc>`, `<helmet>`, `<sc-if>`, `<sc-for>`, `{{ … }}`,
and a `DCLogic` class), so opening one in a browser shows the layout and
styles with one pass of each list and the `{{ }}` names unfilled; read the
script at the bottom for the states (recording, ready, enhanced; email and
code). Fonts load from Google Fonts. All people, workspaces and meetings in
them are sample data.

An older canvas, "Keeper app redesign" (2026-12-16), drew the same app in the
grey Notion style with a sidebar and twelve boards (log in, Home, a page, the
meeting page, the week, search, Settings, the sidebar, the top bar, All
pages, trash, first-run setup). The 2026-12-17 canvas replaced it: the
sidebar and top bar became the rail, and the page, Settings, trash and
first-run boards were not redrawn, which is why design.md §8 specifies them.
The owner then kept the sidebar instead of the rail (2026-12-19): every board
here draws the rail, and design.md §6 says how each sits beside the sidebar.
It is not copied here.
