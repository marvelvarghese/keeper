# keeper-capture (KY) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place
the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| KY1 — what was on screen | | |
| KY2 — speak instead of type | KY-4 in review | |

## Departures from the design

None yet.

## KY-4

What was measured, in a container, on no person's voice and no Mac or Windows
machine: made-up speech of 3.5 and 8.8 seconds became text in 0.8 and 1.0
seconds on 4 cores with the language set, 1.4 and 1.7 with it detected. In
Chromium, with the real editor and a stand-in for the shell, the text landed at
the cursor, over a selection, in a table cell and after a picture, each time as
one undo step.

- **The shortcut works in a page's text**, not everywhere in Keeper: that is
  where there is a cursor to write at. Titles, comments, a synced block's text
  and the chat do not take it.
- **It is Ctrl+Shift+Space on a Mac too**: a page is not told when a key held
  with ⌘ is let go.
- **Two minutes at most**, then what was said is written.
- **The model is asked for, not fetched**: without it the page points to Settings.

A person must still check on a Mac and on a Windows machine: the system asks for
the microphone the first time; hold, speak, let go writes the words; a second
language; Bluetooth headphones; that a meeting being recorded refuses it; and
that Keeper does not take it for a call.
